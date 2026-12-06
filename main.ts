import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';

const W = 472;
const H = 1024;
const buf = new Uint8Array(W * H * 4);

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

function blend(x: number, y: number, r: number, g: number, b: number, a: number): void {
  if (x < 0 || y < 0 || x >= W || y >= H || a <= 0) return;
  const i = (y * W + x) * 4;
  const alpha = a > 1 ? 1 : a;
  const inv = 1 - alpha;
  buf[i] = Math.round(buf[i] * inv + r * alpha);
  buf[i + 1] = Math.round(buf[i + 1] * inv + g * alpha);
  buf[i + 2] = Math.round(buf[i + 2] * inv + b * alpha);
  buf[i + 3] = 255;
}

function roundRectDist(px: number, py: number, x: number, y: number, w: number, h: number, r: number): number {
  const cx = x + w / 2;
  const cy = y + h / 2;
  const dx = Math.abs(px - cx) - (w / 2 - r);
  const dy = Math.abs(py - cy) - (h / 2 - r);
  const ox = dx > 0 ? dx : 0;
  const oy = dy > 0 ? dy : 0;
  return Math.hypot(ox, oy) + Math.min(Math.max(dx, dy), 0) - r;
}

function fillRoundRect(x: number, y: number, w: number, h: number, rad: number, r: number, g: number, b: number, a: number): void {
  const x0 = Math.max(0, Math.floor(x - 1));
  const y0 = Math.max(0, Math.floor(y - 1));
  const x1 = Math.min(W - 1, Math.ceil(x + w + 1));
  const y1 = Math.min(H - 1, Math.ceil(y + h + 1));
  for (let py = y0; py <= y1; py++) {
    for (let px = x0; px <= x1; px++) {
      const d = roundRectDist(px + 0.5, py + 0.5, x, y, w, h, rad);
      if (d < 0.75) blend(px, py, r, g, b, a * clamp(0.5 - d, 0, 1));
    }
  }
}

function strokeRoundRect(x: number, y: number, w: number, h: number, rad: number, thick: number, r: number, g: number, b: number, a: number): void {
  const x0 = Math.max(0, Math.floor(x - thick - 1));
  const y0 = Math.max(0, Math.floor(y - thick - 1));
  const x1 = Math.min(W - 1, Math.ceil(x + w + thick + 1));
  const y1 = Math.min(H - 1, Math.ceil(y + h + thick + 1));
  for (let py = y0; py <= y1; py++) {
    for (let px = x0; px <= x1; px++) {
      const d = Math.abs(roundRectDist(px + 0.5, py + 0.5, x, y, w, h, rad)) - thick / 2;
      if (d < 0.75) blend(px, py, r, g, b, a * clamp(0.5 - d, 0, 1));
    }
  }
}

function fillCircle(cx: number, cy: number, rad: number, r: number, g: number, b: number, a: number): void {
  const x0 = Math.max(0, Math.floor(cx - rad - 1));
  const y0 = Math.max(0, Math.floor(cy - rad - 1));
  const x1 = Math.min(W - 1, Math.ceil(cx + rad + 1));
  const y1 = Math.min(H - 1, Math.ceil(cy + rad + 1));
  for (let py = y0; py <= y1; py++) {
    for (let px = x0; px <= x1; px++) {
      const d = Math.hypot(px + 0.5 - cx, py + 0.5 - cy) - rad;
      if (d < 0.75) blend(px, py, r, g, b, a * clamp(0.5 - d, 0, 1));
    }
  }
}

function distSeg(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return Math.hypot(px - x1, py - y1);
  const t = clamp(((px - x1) * dx + (py - y1) * dy) / l2, 0, 1);
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function drawCapsule(x1: number, y1: number, x2: number, y2: number, rad: number, r: number, g: number, b: number, a: number): void {
  const x0 = Math.max(0, Math.floor(Math.min(x1, x2) - rad - 1));
  const y0 = Math.max(0, Math.floor(Math.min(y1, y2) - rad - 1));
  const x1b = Math.min(W - 1, Math.ceil(Math.max(x1, x2) + rad + 1));
  const y1b = Math.min(H - 1, Math.ceil(Math.max(y1, y2) + rad + 1));
  for (let py = y0; py <= y1b; py++) {
    for (let px = x0; px <= x1b; px++) {
      const d = distSeg(px + 0.5, py + 0.5, x1, y1, x2, y2) - rad;
      if (d < 0.75) blend(px, py, r, g, b, a * clamp(0.5 - d, 0, 1));
    }
  }
}

type Seg = [number, number, number, number];
type Glyph = { w: number; segs: Seg[] };

// Proportional vector glyphs on 0..10 x 0..14 box (baseline y=14, cap y=1, x-height y=5)
const RAW_GLYPHS: Record<string, string> = {
  ' ': '4.5|',
  '.': '3|1.5,13.5,1.5,13.5',
  ',': '3.5|1.8,13.2,1.8,13.8;1.8,13.8,1.1,15.3',
  ':': '3.4|1.7,5.2,1.7,5.2;1.7,10.6,1.7,10.6',
  '!': '3.5|1.6,1.2,1.6,10;1.6,13.2,1.6,13.2',
  '0': '8|4,1,0.5,1,0.5,7.5;0.5,7.5,0.5,14,4,14;4,14,7.5,14,7.5,7.5;7.5,7.5,7.5,1,4,1',
  '1': '6|1.5,3,3.5,1;3.5,1,3.5,14;1.5,14,5.5,14',
  '2': '8|0.8,3.6,1.5,1,4.2,1;4.2,1,7.5,1,7.2,4.5;7.2,4.5,6.8,7,0.8,14;0.8,14,7.4,14',
  '3': '8|1,3,2,1,4.4,1;4.4,1,7.5,1,7,4.2;7,4.2,6.8,7,3.6,7;3.6,7,7.5,7,7.3,10.5;7.3,10.5,7.2,14,4,14;4,14,1.5,14,0.8,11.8',
  '4': '8.2|5.8,14,5.8,1;5.8,1,0.6,9.8;0.6,9.8,7.6,9.8',
  '5': '8|7,1,1.4,1;1.4,1,1.2,6.6;1.2,6.6,4.2,5.6,7.2,7.2;7.2,7.2,8,10.5,6.4,13;6.4,13,4.2,14.5,1,12.5',
  '6': '8|6.8,2.2,4.8,0.6,2.6,1.6;2.6,1.6,0.6,3.5,0.7,8.5;0.7,8.5,0.8,14,4.2,14;4.2,14,7.4,14,7.3,10.2;7.3,10.2,7.2,6.5,4,6.5;4,6.5,1.2,6.5,0.8,9.2',
  '7': '7.6|0.6,1,7,1;7,1,2.6,14',
  '8': '8|4,7,0.8,7,1,3.8;1,3.8,1,1,4,1;4,1,7,1,7,3.8;7,3.8,7.2,7,4,7;4,7,0.4,7,0.6,10.6;0.6,10.6,0.6,14,4,14;4,14,7.4,14,7.4,10.6;7.4,10.6,7.6,7,4,7',
  '9': '8|7.2,5.5,6.8,8.5,4,8.5;4,8.5,0.8,8.5,0.7,4.8;0.7,4.8,0.6,1,4,1;4,1,7.3,1,7.3,6.5;7.3,6.5,7.4,12,5.2,13.4;5.2,13.4,3.2,14.4,1.2,12.6',
  'B': '8.4|1,14,1,1;1,1,4.8,1;4.8,1,7.5,1,7.3,4.2;7.3,4.2,7.2,7.2,4.6,7.2;1,7.2,5,7.2;5,7.2,7.8,7.2,7.6,10.6;7.6,10.6,7.6,14,4.6,14;4.6,14,1,14',
  'C': '8.6|7.6,3.2,6.5,1,4.2,1;4.2,1,0.8,1,0.8,7.5;0.8,7.5,0.8,14,4.2,14;4.2,14,6.6,14,7.6,11.6',
  'D': '8.8|1,14,1,1;1,1,4.4,1;4.4,1,8,1,7.8,7.5;7.8,7.5,8,14,4.4,14;4.4,14,1,14',
  'F': '7.4|1,14,1,1;1,1,6.8,1;1,7.2,5.6,7.2',
  'G': '9|7.8,3.2,6.6,1,4.4,1;4.4,1,0.8,1,0.8,7.5;0.8,7.5,0.8,14,4.6,14;4.6,14,7.8,14,7.8,10.5;7.8,10.5,7.8,8;7.8,8,4.8,8',
  'L': '7|1,1,1,14;1,14,6.4,14',
  'M': '10|1,14,1,1;1,1,5,10;5,10,9,1;9,1,9,14',
  'N': '8.6|1,14,1,1;1,1,7.4,14;7.4,14,7.4,1',
  'O': '9.2|4.6,1,0.8,1,0.8,7.5;0.8,7.5,0.8,14,4.6,14;4.6,14,8.4,14,8.4,7.5;8.4,7.5,8.4,1,4.6,1',
  'S': '8|7,3,6,1,3.8,1;3.8,1,1,1,1,3.8;1,3.8,1,6.4,4.2,7.2;4.2,7.2,7.4,8,7.2,11;7.2,11,7.2,14,4,14;4,14,1.6,14,0.8,11.8',
  'T': '7.6|0.5,1,7.1,1;3.8,1,3.8,14',
  'V': '8.4|0.8,1,4.2,14;7.6,1,4.2,14',
  'Y': '7.8|0.7,1,3.9,8;7.1,1,3.9,8;3.9,8,3.9,14',
  'a': '7.4|1.2,6.2,2.2,4.8,4,4.8;4,4.8,6.4,4.8,6.4,7.5;6.4,7.5,6.4,14;6.4,9,3.5,8.6,1.8,9.8;1.8,9.8,0.6,10.8,0.8,12.5;0.8,12.5,1,14,3.4,14;3.4,14,5.4,14,6.4,12',
  'b': '7.8|1,1,1,14;1,7.4,2.2,4.8,4.2,4.8;4.2,4.8,7,4.8,7,9.4;7,9.4,7,14,4.2,14;4.2,14,2,14,1,11.6',
  'c': '7|6.2,6.8,5.4,4.8,3.6,4.8;3.6,4.8,0.8,4.8,0.8,9.4;0.8,9.4,0.8,14,3.6,14;3.6,14,5.4,14,6.2,12',
  'd': '7.8|6.6,1,6.6,14;6.6,7.4,5.4,4.8,3.4,4.8;3.4,4.8,0.8,4.8,0.8,9.4;0.8,9.4,0.8,14,3.4,14;3.4,14,5.4,14,6.6,11.6',
  'e': '7.4|0.9,9.2,6.5,9.2;6.5,9.2,6.7,4.8,3.7,4.8;3.7,4.8,0.8,4.8,0.8,9.4;0.8,9.4,0.8,14,3.9,14;3.9,14,5.6,14,6.3,12.4',
  'g': '7.8|6.6,5,6.6,14.5;6.6,14.5,6.6,17.8,3.6,17.8;3.6,17.8,1.8,17.8,1,16.4;6.6,7.4,5.4,4.8,3.4,4.8;3.4,4.8,0.8,4.8,0.8,9.2;0.8,9.2,0.8,13.6,3.4,13.6;3.4,13.6,5.4,13.6,6.6,11.4',
  'h': '7.6|1,1,1,14;1,8,2.2,4.8,4.4,4.8;4.4,4.8,6.6,4.8,6.6,8;6.6,8,6.6,14',
  'i': '3.4|1.6,5,1.6,14;1.6,1.6,1.6,1.6',
  'j': '3.8|2.4,5,2.4,14.5;2.4,14.5,2.4,17.8,0.4,17.6;2.4,1.6,2.4,1.6',
  'l': '3.4|1.6,1,1.6,14',
  'm': '11.4|1,5,1,14;1,8,2,4.8,3.8,4.8;3.8,4.8,5.6,4.8,5.6,8;5.6,8,5.6,14;5.6,8,6.6,4.8,8.4,4.8;8.4,4.8,10.2,4.8,10.2,8;10.2,8,10.2,14',
  'n': '7.6|1,5,1,14;1,8,2.2,4.8,4.4,4.8;4.4,4.8,6.6,4.8,6.6,8;6.6,8,6.6,14',
  'o': '7.8|3.9,4.8,0.8,4.8,0.8,9.4;0.8,9.4,0.8,14,3.9,14;3.9,14,7,14,7,9.4;7,9.4,7,4.8,3.9,4.8',
  'p': '7.8|1,5,1,17.8;1,7.4,2.2,4.8,4.2,4.8;4.2,4.8,7,4.8,7,9.4;7,9.4,7,14,4.2,14;4.2,14,2.2,14,1,11.6',
  'r': '5.2|1,5,1,14;1,8.2,2,4.8,4.4,5',
  's': '6.8|5.8,6.6,5,4.8,3.3,4.8;3.3,4.8,1,4.8,1,7;1,7,1,8.8,3.5,9.3;3.5,9.3,6,9.8,6,11.8;6,11.8,6,14,3.4,14;3.4,14,1.4,14,0.8,12.2',
  't': '5|2,2,2,11.6;2,11.6,2,14,4.4,13.8;0.6,5,4,5',
  'u': '7.6|1,5,1,11;1,11,1,14,3.4,14;3.4,14,5.4,14,6.6,11.2;6.6,5,6.6,14',
  'w': '10.2|0.7,5,2.6,14;2.6,14,5.1,6.5;5.1,6.5,7.6,14;7.6,14,9.5,5',
  'y': '7.4|0.9,5,3.7,14;6.5,5,3.7,14;3.7,14,2.5,17.5,0.9,17.5',
  'z': '6.8|0.9,5,5.9,5;5.9,5,0.9,14;0.9,14,5.9,14',
};

const GLYPHS: Record<string, Glyph> = {};
for (const [ch, spec] of Object.entries(RAW_GLYPHS)) {
  const [wStr, rest] = spec.split('|');
  const segs: Seg[] = [];
  if (rest) {
    for (const part of rest.split(';')) {
      const nums = part.split(',').map(Number);
      if (nums.length === 4) segs.push([nums[0], nums[1], nums[2], nums[3]]);
      else if (nums.length === 6) {
        const [x0, y0, cx, cy, x1, y1] = nums;
        let px = x0, py = y0;
        for (let k = 1; k <= 5; k++) {
          const t = k / 5, u = 1 - t;
          const nx = u * u * x0 + 2 * u * t * cx + t * t * x1;
          const ny = u * u * y0 + 2 * u * t * cy + t * t * y1;
          segs.push([px, py, nx, ny]);
          px = nx; py = ny;
        }
      }
    }
  }
  GLYPHS[ch] = { w: Number(wStr), segs };
}

function measureText(text: string, size: number, tracking = 0.4): number {
  const s = size / 14;
  let w = 0;
  for (let i = 0; i < text.length; i++) {
    const g = GLYPHS[text[i]] ?? GLYPHS[' '];
    w += (g.w + tracking) * s;
  }
  return w;
}

function drawText(text: string, x: number, y: number, size: number, weight: number, r: number, g: number, b: number, a: number, tracking = 0.4): void {
  const s = size / 14;
  const rad = weight * size;
  let cx = x;
  for (let i = 0; i < text.length; i++) {
    const gl = GLYPHS[text[i]] ?? GLYPHS[' '];
    if (gl.segs.length > 0) {
      const gx0 = Math.max(0, Math.floor(cx - rad - 2));
      const gy0 = Math.max(0, Math.floor(y - rad - 2));
      const gx1 = Math.min(W - 1, Math.ceil(cx + gl.w * s + rad + 2));
      const gy1 = Math.min(H - 1, Math.ceil(y + 18 * s + rad + 2));
      for (let py = gy0; py <= gy1; py++) {
        for (let px = gx0; px <= gx1; px++) {
          let best = 1e9;
          const ux = px + 0.5, uy = py + 0.5;
          for (const [x1, y1, x2, y2] of gl.segs) {
            const d = distSeg(ux, uy, cx + x1 * s, y + y1 * s, cx + x2 * s, y + y2 * s);
            if (d < best) best = d;
          }
          const sd = best - rad;
          if (sd < 0.75) blend(px, py, r, g, b, a * clamp(0.5 - sd, 0, 1));
        }
      }
    }
    cx += (gl.w + tracking) * s;
  }
}

function drawCentered(text: string, y: number, size: number, weight: number, r: number, g: number, b: number, a: number, tracking = 0.4): void {
  drawText(text, (W - measureText(text, size, tracking)) / 2, y, size, weight, r, g, b, a, tracking);
}

function drawWallpaper(): void {
  for (let y = 0; y < H; y++) {
    const ny = y / H;
    for (let x = 0; x < W; x++) {
      const nx = x / W;
      const wave = Math.sin(nx * 3.1 - ny * 2.4 + 0.5) * 0.5 + 0.5;
      const g1 = Math.exp(-((nx - 0.22) ** 2 / 0.16 + (ny - 0.24) ** 2 / 0.12));
      const g2 = Math.exp(-((nx - 0.82) ** 2 / 0.2 + (ny - 0.58) ** 2 / 0.16));
      const g3 = Math.exp(-((nx - 0.28) ** 2 / 0.24 + (ny - 0.86) ** 2 / 0.14));
      const noise = (((x * 374761393 + y * 668265263) ^ 0x5bd1e995) & 255) / 255 - 0.5;
      const r = clamp(10 + 28 * g1 + 44 * g2 + 18 * g3 + 18 * wave + 10 * (1 - ny) + noise * 1.4, 0, 255);
      const g = clamp(22 + 64 * g1 + 52 * g2 + 56 * g3 + 28 * wave + 16 * (1 - ny) + noise * 1.4, 0, 255);
      const b = clamp(54 + 108 * g1 + 114 * g2 + 92 * g3 + 42 * wave + 26 * (1 - ny) + noise * 1.4, 0, 255);
      const i = (y * W + x) * 4;
      buf[i] = Math.round(r); buf[i + 1] = Math.round(g); buf[i + 2] = Math.round(b); buf[i + 3] = 255;
    }
  }
}

function drawDeltaIcon(x: number, y: number, sz: number): void {
  fillRoundRect(x, y, sz, sz, sz * 0.23, 12, 30, 66, 1);
  const cx = x + sz * 0.5, top = y + sz * 0.2, bot = y + sz * 0.78, hw = sz * 0.31;
  const invSlope = Math.hypot(hw, bot - top) / (bot - top);
  for (let py = Math.floor(top - 1); py <= Math.ceil(bot + 1); py++) {
    const ux = py + 0.5;
    if (ux < top - 1 || ux > bot + 1) continue;
    const t = clamp((ux - top) / (bot - top), 0, 1);
    const span = hw * t;
    for (let px = Math.floor(cx - span - 2); px <= Math.ceil(cx + span + 2); px++) {
      const dx = Math.abs(px + 0.5 - cx);
      const dEdge = (dx - span) / invSlope;
      const dVert = Math.max(top - ux, ux - bot);
      const sd = Math.max(dEdge, dVert);
      if (sd < 0.75) {
        const cov = clamp(0.5 - sd, 0, 1);
        if (px + 0.5 < cx) blend(px, py, 224, 24, 54, cov);
        else blend(px, py, 166, 16, 40, cov);
      }
    }
  }
}

function drawHealthIcon(x: number, y: number, sz: number): void {
  fillRoundRect(x, y, sz, sz, sz * 0.23, 255, 255, 255, 1);
  const hx = x + sz * 0.67, hy = y + sz * 0.36, hs = sz * 0.235;
  fillCircle(hx - hs * 0.44, hy - hs * 0.14, hs * 0.48, 255, 45, 85, 1);
  fillCircle(hx + hs * 0.44, hy - hs * 0.14, hs * 0.48, 255, 45, 85, 1);
  const hBot = hy + hs * 1.12;
  const invSlope = Math.hypot(hs * 0.9, hBot - hy) / (hBot - hy);
  for (let py = Math.floor(hy); py <= Math.ceil(hBot + 1); py++) {
    const t = clamp((py + 0.5 - hy) / (hBot - hy), 0, 1);
    const span = hs * 0.9 * (1 - t);
    for (let px = Math.floor(hx - span - 2); px <= Math.ceil(hx + span + 2); px++) {
      const dEdge = (Math.abs(px + 0.5 - hx) - span) / invSlope;
      const dVert = Math.max(hy - (py + 0.5), (py + 0.5) - hBot);
      const sd = Math.max(dEdge, dVert);
      if (sd < 0.75) blend(px, py, 255, 45, 85, clamp(0.5 - sd, 0, 1));
    }
  }
}

function drawCard(y: number, h: number, icon: 'delta' | 'health', title: string, time: string, line1: string, line2?: string): void {
  const x = 16, w = W - 32;
  fillRoundRect(x, y + 3, w, h, 24, 0, 0, 0, 0.2);
  fillRoundRect(x, y, w, h, 24, 244, 247, 252, 0.88);
  strokeRoundRect(x, y, w, h, 24, 1, 255, 255, 255, 0.55);
  const ix = x + 14, iy = y + (h - 40) / 2;
  if (icon === 'delta') drawDeltaIcon(ix, iy, 40);
  else drawHealthIcon(ix, iy, 40);

  const tx = ix + 52;
  drawText(title, tx, y + 13, 15, 0.088, 16, 18, 24, 1);
  const tw = measureText(time, 12.5, 0.3);
  drawText(time, x + w - 16 - tw, y + 14, 12.5, 0.06, 95, 102, 114, 0.9, 0.3);
  drawText(line1, tx, y + 35, 14, 0.062, 26, 29, 36, 0.94);
  if (line2) drawText(line2, tx, y + 54, 14, 0.062, 26, 29, 36, 0.94);
}

function drawWifi(cx: number, cy: number): void {
  fillCircle(cx, cy, 1.5, 255, 255, 255, 0.95);
  for (const rad of [4.8, 8.2, 11.6]) {
    for (let a = -2.25; a <= -0.89; a += 0.08) {
      fillCircle(cx + Math.cos(a) * rad, cy + Math.sin(a) * rad, 0.85, 255, 255, 255, 0.95);
    }
  }
}

function drawStatusBar(): void {
  fillRoundRect(174, 14, 124, 34, 17, 6, 8, 12, 1);
  drawText('Verizon', 28, 24, 14, 0.078, 255, 255, 255, 0.95, 0.3);
  // Cellular bars
  for (let k = 0; k < 4; k++) {
    const bh = 4 + k * 2.3;
    fillRoundRect(362 + k * 5, 35 - bh, 3.2, bh, 1, 255, 255, 255, 0.95);
  }
  drawWifi(396, 35);
  // Battery
  fillRoundRect(415, 24, 25, 12, 3.2, 255, 255, 255, 0.4);
  fillRoundRect(417, 26, 21, 8, 1.8, 255, 255, 255, 0.96);
  fillRoundRect(441, 28, 2.5, 4, 1, 255, 255, 255, 0.55);
}

function drawLockAndControls(): void {
  const lx = W / 2, ly = 78;
  for (let a = Math.PI; a <= 2 * Math.PI; a += 0.1) {
    fillCircle(lx + Math.cos(a) * 4.5, ly - 2 + Math.sin(a) * 4.8, 1.1, 245, 250, 255, 0.9);
  }
  fillRoundRect(lx - 6.5, ly - 1.5, 13, 10, 2.5, 245, 250, 255, 0.92);

  const bx = 64, rx = W - 64, by = H - 72;
  fillCircle(bx, by, 25, 15, 22, 36, 0.52);
  fillCircle(rx, by, 25, 15, 22, 36, 0.52);
  strokeRoundRect(bx - 25, by - 25, 50, 50, 25, 0.8, 255, 255, 255, 0.2);
  strokeRoundRect(rx - 25, by - 25, 50, 50, 25, 0.8, 255, 255, 255, 0.2);

  // Flashlight icon
  fillRoundRect(bx - 3, by - 4, 6, 14, 1.8, 255, 255, 255, 0.92);
  fillRoundRect(bx - 5.5, by - 9, 11, 5.5, 1.6, 255, 255, 255, 0.92);
  drawCapsule(bx - 3.5, by - 11.5, bx - 4.5, by - 13, 0.9, 255, 255, 255, 0.75);
  drawCapsule(bx, by - 11.5, bx, by - 13.5, 0.9, 255, 255, 255, 0.75);
  drawCapsule(bx + 3.5, by - 11.5, bx + 4.5, by - 13, 0.9, 255, 255, 255, 0.75);

  // Camera icon
  fillRoundRect(rx - 10.5, by - 6.5, 21, 14.5, 3.2, 255, 255, 255, 0.92);
  fillRoundRect(rx - 4.5, by - 9.5, 9, 3.5, 1.4, 255, 255, 255, 0.92);
  fillCircle(rx, by + 0.8, 4.3, 20, 28, 42, 0.95);
  fillCircle(rx, by + 0.8, 2.5, 255, 255, 255, 0.9);
  fillRoundRect((W - 148) / 2, H - 18, 148, 5, 2.5, 255, 255, 255, 0.85);
}

function encodePng(w: number, h: number, rgba: Uint8Array): Buffer {
  const stride = w * 3 + 1;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    raw[y * stride] = 0;
    for (let x = 0; x < w; x++) {
      const si = (y * w + x) * 4;
      const di = y * stride + 1 + x * 3;
      raw[di] = rgba[si]; raw[di + 1] = rgba[si + 1]; raw[di + 2] = rgba[si + 2];
    }
  }
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (b: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const tb = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([tb, data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

drawWallpaper();
drawStatusBar();
drawCentered('Thursday, October 16', 102, 18.5, 0.075, 240, 246, 255, 0.92);
drawCentered('7:42', 132, 92, 0.075, 245, 250, 255, 0.92, 0.25);

drawCard(496, 86, 'delta', 'Now Boarding: DL 418', '44m ago', 'Flight to Chicago is boarding', 'at Gate C14.');
drawCard(592, 66, 'delta', 'Flight Departed', '9m ago', 'DL 418 to Chicago has departed.');
drawCard(668, 66, 'health', 'Sleep Goal Met', 'now', 'You slept 9 hr 14 min. Great job!');

drawLockAndControls();

const outPath = process.env.OUT_PATH ?? '/output/entry.png';
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, encodePng(W, H, buf));
