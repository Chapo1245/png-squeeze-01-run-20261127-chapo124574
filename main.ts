// png-squeeze: lossless PNG re-encoder.
// Reads 8 RGBA screenshots from /input/<id>/image.png and writes the smallest
// lossless PNG it can for each to /output/<id>/image.png.
// Node 22 stdlib only. Deterministic: no clock, no randomness, work budgeted
// by fixed iteration counts only, so two runs write byte-identical files.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { constants, deflateSync, inflateSync } from 'node:zlib';

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const W = 1280;
const H = 720;


// ---------- CRC-32 (PNG) ----------
const CRC_T = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c;
  }
  return t;
})();
function crc32(b, s, e) {
  let c = -1;
  for (let i = s; i < e; i++) c = CRC_T[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

// ---------- PNG decode (to RGBA) ----------
const CH = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = p > a ? p - a : a - p;
  const pb = p > b ? p - b : b - p;
  const pc = p > c ? p - c : c - p;
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function decodePng(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8;
  let w = 0, h = 0, ct = 0, palette = null, trns = null;
  const idat = [];
  while (at + 8 <= bytes.length) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const data = bytes.subarray(at + 8, at + 8 + len);
    at += 12 + len;
    if (type === 'IHDR') {
      w = view.getUint32(at - len - 4); // unused, recomputed below
      const dv = new DataView(data.buffer, data.byteOffset, 13);
      w = dv.getUint32(0); h = dv.getUint32(4); ct = data[9];
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
  }
  const bpp = CH[ct];
  const stride = w * bpp;
  const raw = inflateSync(idat.length === 1 ? idat[0] : Buffer.concat(idat));
  const samples = new Uint8Array(h * stride);
  for (let y = 0; y < h; y++) {
    const ft = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const o = y * stride;
    const p = o - stride;
    if (ft === 0) samples.set(raw.subarray(src, src + stride), o);
    else if (ft === 1) {
      for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (i >= bpp ? samples[o + i - bpp] : 0);
    } else if (ft === 2) {
      for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (y > 0 ? samples[p + i] : 0);
    } else if (ft === 3) {
      for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (((i >= bpp ? samples[o + i - bpp] : 0) + (y > 0 ? samples[p + i] : 0)) >> 1);
    } else {
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? samples[o + i - bpp] : 0;
        const b = y > 0 ? samples[p + i] : 0;
        const c = y > 0 && i >= bpp ? samples[p + i - bpp] : 0;
        samples[o + i] = raw[src + i] + paeth(a, b, c);
      }
    }
  }
  const n = w * h;
  const rgba = new Uint8Array(n * 4);
  if (ct === 6) rgba.set(samples);
  else if (ct === 2) {
    const key = trns === null ? -1 : (trns[1] << 16) | (trns[3] << 8) | trns[5];
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 3, d += 4) {
      rgba[d] = samples[s]; rgba[d + 1] = samples[s + 1]; rgba[d + 2] = samples[s + 2];
      rgba[d + 3] = ((samples[s] << 16) | (samples[s + 1] << 8) | samples[s + 2]) === key ? 0 : 255;
    }
  } else if (ct === 0) {
    const key = trns === null ? -1 : trns[1];
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const g = samples[i];
      rgba[d] = rgba[d + 1] = rgba[d + 2] = g;
      rgba[d + 3] = g === key ? 0 : 255;
    }
  } else if (ct === 4) {
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 2, d += 4) {
      rgba[d] = rgba[d + 1] = rgba[d + 2] = samples[s];
      rgba[d + 3] = samples[s + 1];
    }
  } else {
    const entries = palette.length / 3;
    const lut = new Uint8Array(entries * 4);
    for (let e = 0; e < entries; e++) {
      lut[e * 4] = palette[e * 3]; lut[e * 4 + 1] = palette[e * 3 + 1]; lut[e * 4 + 2] = palette[e * 3 + 2];
      lut[e * 4 + 3] = trns !== null && e < trns.length ? trns[e] : 255;
    }
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const e = samples[i];
      rgba[d] = lut[e * 4]; rgba[d + 1] = lut[e * 4 + 1]; rgba[d + 2] = lut[e * 4 + 2]; rgba[d + 3] = lut[e * 4 + 3];
    }
  }
  return { rgba, width: w, height: h };
}

// ---------- PNG encode ----------
function chunk(type, data, out, at) {
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
  dv.setUint32(at, data.length);
  out[at + 4] = type.charCodeAt(0); out[at + 5] = type.charCodeAt(1);
  out[at + 6] = type.charCodeAt(2); out[at + 7] = type.charCodeAt(3);
  out.set(data, at + 8);
  dv.setUint32(at + 8 + data.length, crc32(out, at + 4, at + 8 + data.length));
  return at + 12 + data.length;
}
function encodePng(w, h, ct, plte, trns, idat) {
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w); dv.setUint32(4, h);
  ihdr[8] = 8; ihdr[9] = ct;
  let size = 8 + (12 + 13) + (12 + idat.length) + 12;
  if (plte) size += 12 + plte.length;
  if (trns) size += 12 + trns.length;
  const out = new Uint8Array(size);
  out.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  let at = 8;
  at = chunk('IHDR', ihdr, out, at);
  if (plte) at = chunk('PLTE', plte, out, at);
  if (trns) at = chunk('tRNS', trns, out, at);
  at = chunk('IDAT', idat, out, at);
  at = chunk('IEND', new Uint8Array(0), out, at);
  return out;
}

// ---------- analysis ----------
function analyse(rgba) {
  const n = rgba.length >>> 2;
  const u32 = new Uint32Array(rgba.buffer, rgba.byteOffset, n);
  let opaque = true, grey = true;
  const counts = new Map();
  let many = false;
  for (let i = 0; i < n; i++) {
    const d = i * 4;
    if (rgba[d + 3] !== 255) opaque = false;
    if (rgba[d] !== rgba[d + 1] || rgba[d] !== rgba[d + 2]) grey = false;
    if (!many) {
      const c = u32[i];
      const k = counts.get(c);
      if (k === undefined) {
        if (counts.size === 256) many = true;
        else counts.set(c, 1);
      } else counts.set(c, k + 1);
    }
  }
  let colours = null;
  if (!many) {
    colours = [];
    for (const [word, count] of counts) {
      const b = new Uint8Array(Uint32Array.of(word).buffer);
      colours.push({ word, count, r: b[0], g: b[1], b: b[2], a: b[3] });
    }
  }
  return { opaque, grey, colours };
}

function transparentKey(rgba, grey) {
  let key = -1;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return null;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (key === -1) key = v;
    else if (key !== v) return null;
  }
  if (key === -1) return null;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (v === key) return null;
  }
  return key;
}

function samplesOf(rgba, ct) {
  const n = rgba.length >>> 2;
  if (ct === 6) return rgba;
  const ch = ct === 0 ? 1 : ct === 4 ? 2 : 3;
  const out = new Uint8Array(n * ch);
  for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += ch) {
    if (ct === 0) out[s] = rgba[d];
    else if (ct === 4) { out[s] = rgba[d]; out[s + 1] = rgba[d + 3]; }
    else { out[s] = rgba[d]; out[s + 1] = rgba[d + 1]; out[s + 2] = rgba[d + 2]; }
  }
  return out;
}

function paletteForm(rgba, colours, order) {
  const lum = (c) => 299 * c.r + 587 * c.g + 114 * c.b;
  const entries = [...colours].sort((x, y) => {
    const ta = x.a === 255 ? 1 : 0, tb = y.a === 255 ? 1 : 0;
    if (ta !== tb) return ta - tb;
    if (ta === 0 && x.a !== y.a) return x.a - y.a;
    if (order === 'luminance') return lum(x) - lum(y) || x.word - y.word;
    if (order === 'first') return x.first - y.first;
    return y.count - x.count || x.word - y.word;
  });
  const index = new Map(entries.map((c, i) => [c.word, i]));
  const plte = new Uint8Array(entries.length * 3);
  let transparent = 0;
  entries.forEach((c, i) => {
    plte[i * 3] = c.r; plte[i * 3 + 1] = c.g; plte[i * 3 + 2] = c.b;
    if (c.a !== 255) transparent = i + 1;
  });
  const trns = transparent === 0 ? null : Uint8Array.from(entries.slice(0, transparent), (c) => c.a);
  const n = rgba.length >>> 2;
  const u32 = new Uint32Array(rgba.buffer, rgba.byteOffset, n);
  const indices = new Uint8Array(n);
  for (let i = 0; i < n; i++) indices[i] = index.get(u32[i]);
  return { colourType: 3, bpp: 1, samples: indices, plte, trns };
}

function formsOf(rgba) {
  const { opaque, grey, colours } = analyse(rgba);
  const forms = [];
  if (colours !== null) {
    // first-seen order for the 'first' variant
    const n = rgba.length >>> 2;
    const u32 = new Uint32Array(rgba.buffer, rgba.byteOffset, n);
    const seen = new Map();
    for (let i = 0; i < n; i++) {
      const c = u32[i];
      if (!seen.has(c)) seen.set(c, i);
    }
    for (const col of colours) col.first = seen.get(col.word);
    for (const order of ['count', 'luminance', 'first']) forms.push(paletteForm(rgba, colours, order));
    if (!grey) return forms;
  }
  const key = opaque ? null : transparentKey(rgba, grey);
  let ct, trns = null;
  if (grey) {
    ct = opaque || key !== null ? 0 : 4;
    if (key !== null) trns = Uint8Array.of(0, key);
  } else {
    ct = opaque || key !== null ? 2 : 6;
    if (key !== null) trns = Uint8Array.of(0, key >>> 16, 0, (key >>> 8) & 0xff, 0, key & 0xff);
  }
  const bpp = { 0: 1, 2: 3, 4: 2, 6: 4 }[ct];
  forms.push({ colourType: ct, bpp, samples: samplesOf(rgba, ct), plte: null, trns });
  return forms;
}

// ---------- filtering ----------
function filterRow(type, cur, prev, bpp, out) {
  const n = cur.length;
  if (type === 0) { out.set(cur); return; }
  if (type === 1) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (i >= bpp ? cur[i - bpp] : 0);
  } else if (type === 2) {
    if (prev === null) { out.set(cur); return; }
    for (let i = 0; i < n; i++) out[i] = cur[i] - prev[i];
  } else if (type === 3) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (((i >= bpp ? cur[i - bpp] : 0) + (prev === null ? 0 : prev[i])) >> 1);
  } else {
    for (let i = 0; i < n; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev === null ? 0 : prev[i];
      const c = prev !== null && i >= bpp ? prev[i - bpp] : 0;
      out[i] = cur[i] - paeth(a, b, c);
    }
  }
}
function signedSum(row) {
  let s = 0;
  for (let i = 0; i < row.length; i++) { const v = row[i]; s += v < 128 ? v : 256 - v; }
  return s;
}
function pairsOf(row, seen, stamp) {
  let n = 0;
  for (let i = 1; i < row.length; i++) {
    const pair = (row[i - 1] << 8) | row[i];
    if (seen[pair] !== stamp) { seen[pair] = stamp; n++; }
  }
  return n;
}

const BRUTE_CONTEXT = 32768;
function filtered(samples, w, h, bpp, choice, raw) {
  const stride = w * bpp;
  const trial = [];
  for (let t = 0; t < 5; t++) { const r = new Uint8Array(stride + 1); r[0] = t; trial.push(r); }
  const seen = new Uint32Array(65536);
  let stamp = 0;
  for (let y = 0; y < h; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const at = y * (stride + 1);
    if (typeof choice === 'number') {
      raw[at] = choice;
      filterRow(choice, cur, prev, bpp, raw.subarray(at + 1, at + 1 + stride));
      continue;
    }
    const before = raw.subarray(Math.max(0, at - BRUTE_CONTEXT), at);
    let type = 0, best = Infinity;
    for (let t = 0; t < 5; t++) {
      filterRow(t, cur, prev, bpp, trial[t].subarray(1));
      let cost;
      if (choice === 'minsum') cost = signedSum(trial[t].subarray(1));
      else if (choice === 'pairs') cost = pairsOf(trial[t].subarray(1), seen, ++stamp);
      else cost = deflateSync(trial[t], before.length === 0 ? { level: 4, memLevel: 9 } : { level: 4, memLevel: 9, dictionary: before }).length;
      if (cost < best) { best = cost; type = t; }
    }
    raw.set(trial[type], at);
  }
  return raw;
}

// Own DEFLATE encoder (zopfli-style, simplified): greedy-lazy LZ77 with hash
// chains, two cost-refinement passes, length-limited dynamic Huffman per
// block, fixed-block fallback. Deterministic. No clock.

// ---- DEFLATE tables ----
const LEN_BASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
const LEN_EXTRA = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
const DIST_BASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
const DIST_EXTRA = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
const CLEN_ORDER = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];

function lenCode(len) {
  // returns [code, extraBits, extraValue]
  if (len === 258) return [285, 0, 0];
  let lo = 0, hi = 28;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (LEN_BASE[mid] <= len) lo = mid; else hi = mid - 1; }
  const c = lo;
  return [257 + c, LEN_EXTRA[c], len - LEN_BASE[c]];
}
function distCode(d) {
  let lo = 0, hi = 29;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (DIST_BASE[mid] <= d) lo = mid; else hi = mid - 1; }
  return [lo, DIST_EXTRA[lo], d - DIST_BASE[lo]];
}

// ---- Huffman: lengths (max 15) ----
// Unlimited Huffman via heap; if any length exceeds maxBits, fall back to
// package-merge (Moffat & Turpin), which is optimal under the length limit.
// (The zlib-style overflow fix under-corrects when leaves sit deeper than
// maxBits+1, leaving Kraft > 1 and an invalid stream.)
function huffLengths(freq, maxBits) {
  const n = freq.length;
  const len = new Uint8Array(n);
  const nodes = [];
  for (let s = 0; s < n; s++) if (freq[s] > 0) nodes.push({ f: freq[s], s });
  if (nodes.length === 0) return len;
  if (nodes.length === 1) { len[nodes[0].s] = 1; return len; }
  const heap = nodes.slice();
  const cmp = (a, b) => a.f - b.f || (a.s - b.s);
  const hpush = (x) => {
    heap.push(x);
    let i = heap.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (cmp(heap[p], heap[i]) <= 0) break; const t = heap[p]; heap[p] = heap[i]; heap[i] = t; i = p; }
  };
  const hpop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1; let m = i;
        if (l < heap.length && cmp(heap[l], heap[m]) < 0) m = l;
        if (r < heap.length && cmp(heap[r], heap[m]) < 0) m = r;
        if (m === i) break;
        const t = heap[m]; heap[m] = heap[i]; heap[i] = t; i = m;
      }
    }
    return top;
  };
  heap.length = 0;
  for (const x of nodes) hpush(x);
  while (heap.length > 1) {
    const a = hpop(), b = hpop();
    hpush({ f: a.f + b.f, s: -1, l: a, r: b });
  }
  const root = heap[0];
  const depth = new Int16Array(n);
  let maxDepth = 0;
  const walk = (nd, d) => {
    if (nd.s >= 0) { depth[nd.s] = d; if (d > maxDepth) maxDepth = d; return; }
    walk(nd.l, d + 1); walk(nd.r, d + 1);
  };
  walk(root, 0);
  if (maxDepth <= maxBits) {
    for (let s = 0; s < n; s++) len[s] = depth[s];
    return len;
  }
  return packageMergeLengths(freq, maxBits);
}

function packageMergeLengths(freq, maxBits) {
  const n = freq.length;
  const len = new Uint8Array(n);
  const syms = [];
  for (let s = 0; s < n; s++) if (freq[s] > 0) syms.push(s);
  const m = syms.length;
  if (m === 0) return len;
  if (m === 1) { len[syms[0]] = 1; return len; }
  const singletons = syms.map((s) => ({ w: freq[s], set: [s] }));
  singletons.sort((a, b) => a.w - b.w);
  const merge = (a, b) => {
    const out = [];
    let i = 0, j = 0;
    while (i < a.length && j < b.length) {
      if (a[i].w <= b[j].w) out.push(a[i++]); else out.push(b[j++]);
    }
    while (i < a.length) out.push(a[i++]);
    while (j < b.length) out.push(b[j++]);
    return out;
  };
  const pack = (list) => {
    const out = [];
    for (let i = 0; i + 1 < list.length; i += 2) {
      out.push({ w: list[i].w + list[i + 1].w, set: list[i].set.concat(list[i + 1].set) });
    }
    if (list.length % 2 === 1) out.push(list[list.length - 1]);
    return out;
  };
  let cur = singletons;
  for (let r = 0; r < maxBits - 1; r++) cur = merge(pack(cur), singletons);
  const take = cur.slice(0, 2 * m - 2);
  for (const item of take) for (const s of item.set) len[s]++;
  return len;
}

function canonicalCodes(len) {
  const n = len.length;
  const codes = new Uint16Array(n);
  const blCount = new Int32Array(16);
  for (let s = 0; s < n; s++) if (len[s] > 0) blCount[len[s]]++;
  const next = new Int32Array(16);
  let code = 0;
  for (let b = 1; b <= 15; b++) { code = (code + blCount[b - 1]) << 1; next[b] = code; }
  for (let s = 0; s < n; s++) {
    const l = len[s];
    if (l > 0) {
      // reverse bits
      let c = next[l]++;
      let r = 0;
      for (let i = 0; i < l; i++) { r = (r << 1) | (c & 1); c >>>= 1; }
      codes[s] = r;
    }
  }
  return codes;
}

// ---- bit writer ----
class BitWriter {
  constructor(cap) { this.buf = new Uint8Array(cap); this.at = 0; this.bit = 0; this.acc = 0; }
  grow() {
    const nb = new Uint8Array(this.buf.length * 2);
    nb.set(this.buf); this.buf = nb;
  }
  put(code, len) {
    this.acc |= code << this.bit;
    this.bit += len;
    while (this.bit >= 8) {
      if (this.at >= this.buf.length) this.grow();
      this.buf[this.at++] = this.acc & 0xff;
      this.acc >>>= 8; this.bit -= 8;
    }
  }
  align() {
    if (this.bit > 0) {
      if (this.at >= this.buf.length) this.grow();
      this.buf[this.at++] = this.acc & 0xff;
      this.acc = 0; this.bit = 0;
    }
  }
  bytes() { return this.buf.subarray(0, this.at); }
}

// ---- Optimal-parsing (shortest-path) LZ77 ----
// Precompute the longest match at EVERY position (chain search, insert as we
// go). Then a forward DP picks, globally, literal vs match at each position.
// Options per position: literal, or the longest match (and two shorter
// lengths, which helps the next match align). Costs come from costAt(pos).
function computeMatches(data) {
  const n = data.length;
  const head = new Int32Array(HASH_SIZE).fill(-1);
  const prev = new Int32Array(n).fill(-1);
  const mlen = new Uint16Array(n);
  const mdist = new Uint16Array(n);
  const hashAt = (p) => (((data[p] << 10) ^ (data[p + 1] << 5) ^ data[p + 2]) & (HASH_SIZE - 1));
  for (let p = 0; p < n; p++) {
    if (p + 2 < n) {
      const h = hashAt(p);
      let cur = head[h];
      let bestLen = 2, bestDist = 0;
      let chain = 0;
      const maxLen = Math.min(258, n - p);
      while (cur !== -1 && chain < 128) {
        const dist = p - cur;
        if (dist > 32768) break;
        // quick reject: this candidate can only beat bestLen if the byte at
        // bestLen matches (zlib's trick); skips the full compare otherwise.
        if (data[cur + bestLen] === data[p + bestLen]) {
          let l = 0;
          while (l < maxLen && data[cur + l] === data[p + l]) l++;
          if (l > bestLen) {
            bestLen = l; bestDist = dist;
            if (l >= maxLen) break;
            if (l >= 32 && chain >= 8) break;
          }
        }
        cur = prev[cur];
        chain++;
      }
      if (bestLen >= 3) { mlen[p] = bestLen; mdist[p] = bestDist; }
      prev[p] = head[h];
      head[h] = p;
    }
  }
  return { mlen, mdist };
}

function dpParse(data, mlen, mdist, costAt) {
  const n = data.length;
  const INF = 1e18;
  const cost = new Float64Array(n + 1);
  cost.fill(INF);
  cost[0] = 0;
  const prevPos = new Int32Array(n + 1);
  const prevLen = new Uint16Array(n + 1);
  const matchCost = (len, dist, c) => {
    const [lc, le] = lenCode(len);
    const [dc, de] = distCode(dist);
    return c.lit[lc] + le + c.dist[dc] + de;
  };
  for (let i = 0; i < n; i++) {
    const ci = cost[i];
    if (ci === INF) continue;
    const c = costAt(i);
    // literal
    let nc = ci + c.lit[data[i]];
    if (nc < cost[i + 1]) { cost[i + 1] = nc; prevPos[i + 1] = i; prevLen[i + 1] = 1; }
    const L = mlen[i];
    if (L >= 3) {
      const d = mdist[i];
      for (let k = 0; k < 3 && L - k >= 3; k++) {
        const len = L - k;
        nc = ci + matchCost(len, d, c);
        if (nc < cost[i + len]) { cost[i + len] = nc; prevPos[i + len] = i; prevLen[i + len] = len; }
      }
    }
  }
  // backward walk
  const kind = [], lit = [], ml = [], md = [], pos = [];
  let i = n;
  const rev = [];
  while (i > 0) {
    const p = prevPos[i], l = prevLen[i];
    rev.push([p, l]);
    i = p;
  }
  rev.reverse();
  for (const [p, l] of rev) {
    if (l === 1) { kind.push(0); lit.push(data[p]); pos.push(p); }
    else { kind.push(1); lit.push(0); ml.push(l); md.push(mdist[p]); pos.push(p); }
  }
  return { kind, lit, mlen: ml, mdist: md, pos };
}

// ---- LZ77 parse of the whole input (greedy-lazy), matches may span block
// boundaries (the 32 KiB window is the only limit). Tokens carry their start
// position so they can be split into Huffman blocks afterwards.
// costAt(pos) -> {lit, dist} bit-length tables for the block holding pos.
const HASH_BITS = 15;
const HASH_SIZE = 1 << HASH_BITS;
const MAX_CHAIN = 512;
const GOOD_LEN = 64;

function parseGlobal(data, costAt) {
  const n = data.length;
  const head = new Int32Array(HASH_SIZE).fill(-1);
  const prev = new Int32Array(n).fill(-1);
  const hashAt = (p) => (((data[p] << 10) ^ (data[p + 1] << 5) ^ data[p + 2]) & (HASH_SIZE - 1));
  const kind = []; // 0 literal, 1 match
  const lit = [];
  const mlen = [];
  const mdist = [];
  const pos = [];
  const insert = (p) => {
    if (p + 2 >= n) return;
    const h = hashAt(p);
    prev[p] = head[h];
    head[h] = p;
  };
  const longestAt = (p) => {
    if (p + 2 >= n) return [0, 0];
    const h = hashAt(p);
    let cur = head[h];
    let bestLen = 2, bestDist = 0;
    let chain = 0;
    const maxLen = Math.min(258, n - p);
    while (cur !== -1 && chain < MAX_CHAIN) {
      const dist = p - cur;
      if (dist > 32768) break;
      // quick reject: only a candidate matching at bestLen can beat it
      if (data[cur + bestLen] === data[p + bestLen]) {
        let l = 0;
        while (l < maxLen && data[cur + l] === data[p + l]) l++;
        if (l > bestLen) {
          bestLen = l; bestDist = dist;
          if (l >= maxLen) break;
          if (l >= GOOD_LEN && chain >= 8) break;
        }
      }
      cur = prev[cur];
      chain++;
    }
    if (bestLen < 3) return [0, 0];
    return [bestLen, bestDist];
  };
  let i = 0;
  while (i < n) {
    if (i + 2 >= n) { kind.push(0); lit.push(data[i]); pos.push(i); insert(i); i++; continue; }
    const c0 = costAt(i);
    const [len0, dist0] = longestAt(i);
    if (len0 === 0) { kind.push(0); lit.push(data[i]); pos.push(i); insert(i); i++; continue; }
    let takeLit = false;
    if (i + 1 < n - 2) {
      const [len1, dist1] = longestAt(i + 1);
      if (len1 > 0 && len1 > len0) {
        const c1 = costAt(i + 1);
        const costM = (len, dist, c) => {
          const [lc, le] = lenCode(len);
          const [dc, de] = distCode(dist);
          return c.lit[lc] + le + c.dist[dc] + de;
        };
        if (costM(len1, dist1, c1) < costM(len0, dist0, c0) + c0.lit[data[i]]) takeLit = true;
      }
    }
    if (takeLit) { kind.push(0); lit.push(data[i]); pos.push(i); insert(i); i++; continue; }
    kind.push(1); lit.push(0); mlen.push(len0); mdist.push(dist0); pos.push(i);
    for (let k = 0; k < len0; k++) insert(i + k);
    i += len0;
  }
  return { kind, lit, mlen, mdist, pos };
}

// fixed Huffman lengths
const FIXED_LIT_LEN = new Uint8Array(288);
const FIXED_DIST_LEN = new Uint8Array(30);
for (let s = 0; s < 288; s++) FIXED_LIT_LEN[s] = s < 144 ? 8 : s < 256 ? 9 : s < 280 ? 7 : 8;
for (let s = 0; s < 30; s++) FIXED_DIST_LEN[s] = 5;

// Per-block frequencies from a global token stream: token t belongs to the
// block its start position falls in. Returns {freqs, starts} where starts[b]
// is the first token index of block b (starts[nblocks] = token count).
const BLOCK = 131072;
function blockSplit(parsed, nblocks) {
  const freqs = [];
  for (let b = 0; b < nblocks; b++) freqs.push({ lit: new Int32Array(288), dist: new Int32Array(30) });
  const starts = new Int32Array(nblocks + 1);
  const mstarts = new Int32Array(nblocks + 1);
  let b = 0;
  starts[0] = 0;
  mstarts[0] = 0;
  for (let k = 1; k <= nblocks; k++) { starts[k] = -1; mstarts[k] = -1; }
  let mi = 0;
  for (let t = 0; t < parsed.kind.length; t++) {
    while (b + 1 < nblocks && parsed.pos[t] >= (b + 1) * BLOCK) { b++; starts[b] = t; mstarts[b] = mi; }
    if (parsed.kind[t] === 0) freqs[b].lit[parsed.lit[t]]++;
    else {
      const [lc] = lenCode(parsed.mlen[mi]);
      freqs[b].lit[lc]++;
      const [dc] = distCode(parsed.mdist[mi]);
      freqs[b].dist[dc]++;
      mi++;
    }
  }
  for (let k = 0; k < nblocks; k++) freqs[k].lit[256]++; // end of block
  starts[nblocks] = parsed.kind.length;
  mstarts[nblocks] = mi;
  // a block with no token starting inside it takes the next block's start
  for (let k = nblocks - 1; k >= 1; k--) {
    if (starts[k] === -1) { starts[k] = starts[k + 1]; mstarts[k] = mstarts[k + 1]; }
  }
  return { freqs, starts, mstarts };
}

function blockLengths(freqs) {
  return freqs.map((f) => ({ lit: huffLengths(f.lit, 15), dist: huffLengths(f.dist, 15) }));
}

// Encode tokens [t0, t1) of the global stream plus end-of-block.
function encodeTokens(bw, parsed, t0, t1, mi0, litLen, distLen, litCode, distCodeArr) {
  let mi = mi0;
  for (let t = t0; t < t1; t++) {
    if (parsed.kind[t] === 0) { const b = parsed.lit[t]; bw.put(litCode[b], litLen[b]); }
    else {
      const [lc, le, lv] = lenCode(parsed.mlen[mi]);
      const [dc, de, dv] = distCode(parsed.mdist[mi]);
      bw.put(litCode[lc], litLen[lc]);
      if (le > 0) bw.put(lv, le);
      bw.put(distCodeArr[dc], distLen[dc]);
      if (de > 0) bw.put(dv, de);
      mi++;
    }
  }
  bw.put(litCode[256], litLen[256]);
}

function encodeBlockDynamic(bw, parsed, t0, t1, mi0, litLen, distLen) {
  const litCode = canonicalCodes(litLen);
  const distCodeArr = canonicalCodes(distLen);
  let hlit = 288;
  while (hlit > 257 && litLen[hlit - 1] === 0) hlit--;
  let hdist = 30;
  while (hdist > 1 && distLen[hdist - 1] === 0) hdist--;
  const all = new Uint8Array(hlit + hdist);
  all.set(litLen.subarray(0, hlit), 0);
  all.set(distLen.subarray(0, hdist), hlit);
  const rle = [];
  let p = 0;
  while (p < all.length) {
    const v = all[p];
    if (v === 0) {
      let run = 1;
      while (p + run < all.length && all[p + run] === 0 && run < 138) run++;
      if (run >= 11) { rle.push([18, run - 11, 7]); }
      else if (run >= 3) { rle.push([17, run - 3, 3]); }
      else for (let k = 0; k < run; k++) rle.push([0, 0, 0]);
      p += run;
    } else {
      let run = 1;
      while (p + run < all.length && all[p + run] === v && run < 7) run++;
      if (run >= 4) { rle.push([v, 0, 0]); rle.push([16, run - 4, 2]); p += run; }
      else { rle.push([v, 0, 0]); p += 1; }
    }
  }
  const clFreq = new Int32Array(19);
  for (const [s] of rle) clFreq[s]++;
  const clLen = huffLengths(clFreq, 7);
  const clCode = canonicalCodes(clLen);
  let hclen = 19;
  while (hclen > 4 && clLen[CLEN_ORDER[hclen - 1]] === 0) hclen--;
  bw.put(2, 2); // BTYPE dynamic
  bw.put(hlit - 257, 5);
  bw.put(hdist - 1, 5);
  bw.put(hclen - 4, 4);
  for (let k = 0; k < hclen; k++) bw.put(clLen[CLEN_ORDER[k]], 3);
  for (const [s, extra, eb] of rle) { bw.put(clCode[s], clLen[s]); if (eb > 0) bw.put(extra, eb); }
  encodeTokens(bw, parsed, t0, t1, mi0, litLen, distLen, litCode, distCodeArr);
}

function encodeBlockFixed(bw, parsed, t0, t1, mi0) {
  const litCode = canonicalCodes(FIXED_LIT_LEN);
  const distCodeArr = canonicalCodes(FIXED_DIST_LEN);
  bw.put(1, 2); // BTYPE fixed
  encodeTokens(bw, parsed, t0, t1, mi0, FIXED_LIT_LEN, FIXED_DIST_LEN, litCode, distCodeArr);
}

function adler32(bytes) {
  let a = 1, b = 0;
  for (let i = 0; i < bytes.length;) {
    const end = Math.min(bytes.length, i + 5552);
    for (; i < end; i++) { a += bytes[i]; b += a; }
    a %= 65521; b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}


function deflateWith(data, parseFn, passes) {
  const bw = new BitWriter(data.length + 1024);
  bw.buf[bw.at++] = 0x78; bw.buf[bw.at++] = 0x9c; // zlib header
  const nblocks = Math.max(1, Math.ceil(data.length / BLOCK));
  const FIXED = { lit: FIXED_LIT_LEN, dist: FIXED_DIST_LEN };
  // pass 1: parse with fixed costs, per-block lengths
  let parsed = parseFn(data, () => FIXED);
  let split = blockSplit(parsed, nblocks);
  let lengths = blockLengths(split.freqs);
  // further passes: re-parse with per-block dynamic costs (floored at fixed
  // for symbols the previous pass never used, else they look free)
  const floorLen = (len, fixed) => {
    const out = new Uint8Array(len.length);
    for (let s = 0; s < len.length; s++) out[s] = len[s] > 0 ? len[s] : fixed[s];
    return out;
  };
  for (let p = 1; p < passes; p++) {
    const costLens = lengths.map(({ lit, dist }) => ({ lit: floorLen(lit, FIXED_LIT_LEN), dist: floorLen(dist, FIXED_DIST_LEN) }));
    parsed = parseFn(data, (pos) => costLens[Math.min((pos / BLOCK) | 0, nblocks - 1)]);
    split = blockSplit(parsed, nblocks);
    lengths = blockLengths(split.freqs);
  }
  // encode: per block, dynamic vs fixed by measured size
  for (let bi = 0; bi < nblocks; bi++) {
    const last = bi === nblocks - 1;
    const t0 = split.starts[bi], t1 = split.starts[bi + 1], mi0 = split.mstarts[bi];
    const { lit: litLen, dist: distLen } = lengths[bi];
    const bwDyn = new BitWriter((t1 - t0) * 2 + 4096);
    bwDyn.put(last ? 1 : 0, 1);
    encodeBlockDynamic(bwDyn, parsed, t0, t1, mi0, litLen, distLen);
    const dynBits = bwDyn.at * 8 + bwDyn.bit;
    const bwFix = new BitWriter((t1 - t0) * 2 + 4096);
    bwFix.put(last ? 1 : 0, 1);
    encodeBlockFixed(bwFix, parsed, t0, t1, mi0);
    const fixBits = bwFix.at * 8 + bwFix.bit;
    bw.put(last ? 1 : 0, 1);
    if (dynBits <= fixBits) encodeBlockDynamic(bw, parsed, t0, t1, mi0, litLen, distLen);
    else encodeBlockFixed(bw, parsed, t0, t1, mi0);
  }
  // adler32 (byte-aligned after the last block)
  bw.align();
  const ad = adler32(data);
  if (bw.at + 4 > bw.buf.length) { const nb = new Uint8Array(bw.at + 8); nb.set(bw.buf); bw.buf = nb; }
  bw.buf[bw.at++] = (ad >>> 24) & 0xff;
  bw.buf[bw.at++] = (ad >>> 16) & 0xff;
  bw.buf[bw.at++] = (ad >>> 8) & 0xff;
  bw.buf[bw.at++] = ad & 0xff;
  return bw.bytes();
}

function deflateOwn(data) {
  return deflateWith(data, parseGlobal, 2);
}

function deflateDP(data, passes = 2) {
  const m = computeMatches(data);
  return deflateWith(data, (d, costAt) => dpParse(d, m.mlen, m.mdist, costAt), passes);
}


// ---------- screen + encode ----------
const SCREEN = { level: 6, memLevel: 8, strategy: constants.Z_DEFAULT_STRATEGY };
const FINAL = { level: 9, memLevel: 9, strategy: constants.Z_DEFAULT_STRATEGY };
const FILTERS_PALETTE = [0, 1, 2, 3, 4, 'minsum', 'pairs'];
const FILTERS_CHANNELS = [0, 1, 2, 3, 4, 'minsum', 'pairs'];

function chunkBytes(form) {
  return (form.plte === null ? 0 : 12 + form.plte.length) + (form.trns === null ? 0 : 12 + form.trns.length);
}

function deflateBest(data) {
  const mine = deflateDP(data, 4);
  const z = deflateSync(data, FINAL);
  return mine.length <= z.length ? mine : z;
}

function squeeze(rgba, w, h) {
  const forms = formsOf(rgba);
  let best = null;
  let spare = null;
  for (const form of forms) {
    const size = h * (w * form.bpp + 1);
    const chunks = chunkBytes(form);
    const filters = form.colourType === 3 ? FILTERS_PALETTE : FILTERS_CHANNELS;
    for (const choice of filters) {
      const data = filtered(form.samples, w, h, form.bpp, choice, spare !== null && spare.length === size ? spare : new Uint8Array(size));
      spare = null;
      const zlib = deflateSync(data, SCREEN);
      const bytes = zlib.length + chunks;
      if (best === null || bytes < best.bytes) {
        if (best !== null) spare = best.data;
        best = { form, data, bytes };
      } else spare = data;
    }
  }
  // second stage: true brute-force filter search on the winning form only
  {
    const form = best.form;
    const size = h * (w * form.bpp + 1);
    const chunks = chunkBytes(form);
    const data = filtered(form.samples, w, h, form.bpp, 'brute', new Uint8Array(size));
    const zlib = deflateSync(data, SCREEN);
    if (zlib.length + chunks < best.bytes) best = { form, data, bytes: zlib.length + chunks };
  }
  const idat = deflateBest(best.data);
  return encodePng(w, h, best.form.colourType, best.form.plte, best.form.trns, idat);
}

// ---------- main ----------
for (const id of readdirSync(INPUT).sort()) {
  const { rgba, width, height } = decodePng(new Uint8Array(readFileSync(join(INPUT, id, 'image.png'))));
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'image.png'), squeeze(rgba, width, height));
}
