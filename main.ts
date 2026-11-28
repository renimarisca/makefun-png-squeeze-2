// PNG Squeeze — make.fun png-squeeze-01-run-20261127 (account 2, @reni).
//
// Lossless PNG re-compressor: decodes each 1280x720 RGBA screenshot,
// screens colour-type reductions (palette / grey / RGB / grey+alpha / RGBA
// / transparent-key + tRNS) and per-row filter assignments (fixed, adjacent
// -pair heuristic, brute-force compressed-size search) at zlib level 6,
// then finalises the best two streams at level 9 with a small settings
// sweep (memLevel 8 / 7, default / Z_FILTERED, plus L9/m7/Z_FILTERED on
// the best-screened finalist) and an optional
// region-aware block-split experiment (Z_SYNC_FLUSH boundaries inside a
// single zlib stream — never separately compressed blocks).
//
// Deterministic by construction: fixed candidate order, explicit
// tie-breaks, no clock reads, no randomness, no environment-driven
// decisions (env/argv only select input/output paths). Node 22 stdlib
// only (node:fs, node:path, node:zlib). Plain JavaScript in a .ts file
// (erasable syntax only).
//
// Usage: node main.ts [inputDir] [outputDir]
//   Defaults honour MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR, else
//   /input and /output (the graded layout).

import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";

// ---------------------------------------------------------------- CRC-32

const CRC_TABLE = (function buildCrcTable() {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------- PNG I/O

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

// Decode any bit-depth-8, non-interlaced PNG of colour type 0/2/3/4/6
// into { width, height, rgba } (RGBA, 4 bytes/pixel, row-major).
function decodePng(buf) {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error("bad PNG signature");
  }
  let off = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette = null; // Buffer of RGB triples
  let trns = null; // Buffer
  const idatParts = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === "PLTE") {
      palette = Buffer.from(data);
    } else if (type === "tRNS") {
      trns = Buffer.from(data);
    } else if (type === "IDAT") {
      idatParts.push(Buffer.from(data));
    } else if (type === "IEND") {
      break;
    }
    off += 12 + len;
  }
  if (width === 0 || height === 0) throw new Error("no IHDR");
  if (bitDepth !== 8) throw new Error("unsupported bit depth " + bitDepth);
  if (interlace !== 0) throw new Error("interlaced input unsupported");
  const bppByType = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const bpp = bppByType[colorType];
  if (bpp === undefined) throw new Error("unsupported colour type " + colorType);
  const raw = zlib.inflateSync(Buffer.concat(idatParts));
  const rowBytes = width * bpp;
  const stride = rowBytes + 1;
  if (raw.length < stride * height) throw new Error("truncated IDAT data");
  // Unfilter into a samples buffer.
  const samples = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * stride];
    const row = raw.subarray(y * stride + 1, (y + 1) * stride);
    const out = samples.subarray(y * rowBytes, (y + 1) * rowBytes);
    const prev = y > 0 ? samples.subarray((y - 1) * rowBytes, y * rowBytes) : null;
    for (let i = 0; i < rowBytes; i++) {
      const a = i >= bpp ? out[i - bpp] : 0;
      const b = prev ? prev[i] : 0;
      const c = i >= bpp && prev ? prev[i - bpp] : 0;
      let v = row[i];
      if (f === 1) v = (v + a) & 0xff;
      else if (f === 2) v = (v + b) & 0xff;
      else if (f === 3) v = (v + ((a + b) >> 1)) & 0xff;
      else if (f === 4) v = (v + paeth(a, b, c)) & 0xff;
      else if (f !== 0) throw new Error("bad filter type " + f);
      out[i] = v;
    }
  }
  // Expand samples to RGBA.
  const rgba = Buffer.alloc(width * height * 4);
  const n = width * height;
  if (colorType === 6) {
    samples.copy(rgba);
  } else if (colorType === 2) {
    for (let i = 0; i < n; i++) {
      rgba[i * 4] = samples[i * 3];
      rgba[i * 4 + 1] = samples[i * 3 + 1];
      rgba[i * 4 + 2] = samples[i * 3 + 2];
      rgba[i * 4 + 3] = 255;
    }
  } else if (colorType === 0) {
    for (let i = 0; i < n; i++) {
      const g = samples[i];
      rgba[i * 4] = g;
      rgba[i * 4 + 1] = g;
      rgba[i * 4 + 2] = g;
      rgba[i * 4 + 3] = 255;
    }
  } else if (colorType === 4) {
    for (let i = 0; i < n; i++) {
      const g = samples[i * 2];
      rgba[i * 4] = g;
      rgba[i * 4 + 1] = g;
      rgba[i * 4 + 2] = g;
      rgba[i * 4 + 3] = samples[i * 2 + 1];
    }
  } else if (colorType === 3) {
    if (!palette) throw new Error("palette image without PLTE");
    for (let i = 0; i < n; i++) {
      const idx = samples[i];
      if (idx * 3 + 2 >= palette.length) throw new Error("palette index out of range");
      rgba[i * 4] = palette[idx * 3];
      rgba[i * 4 + 1] = palette[idx * 3 + 1];
      rgba[i * 4 + 2] = palette[idx * 3 + 2];
      rgba[i * 4 + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  }
  return { width, height, rgba };
}

// ------------------------------------------------------------- analysis

// Single scan: opaque / grey flags, colour histogram (first-appearance
// order), and the transparent-key test.
function analyse(rgba) {
  const n = rgba.length / 4;
  let opaque = true;
  let grey = true;
  const hist = new Map(); // packed RGBA -> { count, first }
  const transparentRgb = new Map(); // packed RGB -> count (alpha == 0)
  let nonTransparentOpaque = true;
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    const a = rgba[i * 4 + 3];
    if (a !== 255) opaque = false;
    if (r !== g || g !== b) grey = false;
    if (a === 0) {
      const rgb = ((r << 16) | (g << 8) | b) >>> 0;
      transparentRgb.set(rgb, (transparentRgb.get(rgb) || 0) + 1);
    } else if (a !== 255) {
      nonTransparentOpaque = false;
    }
    const key = (((r << 24) | (g << 16) | (b << 8) | a) >>> 0);
    const e = hist.get(key);
    if (e) e.count++;
    else hist.set(key, { count: 1, first: i });
  }
  // Transparent key usable iff exactly one fully-transparent RGB value
  // exists and every non-transparent pixel is opaque.
  let transKey = -1;
  if (transparentRgb.size === 1 && nonTransparentOpaque) {
    transKey = transparentRgb.keys().next().value;
    // The key is only safe if NO opaque pixel shares that RGB value:
    // otherwise the keyed form would turn those opaque pixels
    // transparent on decode (fuzz c08: grey value 77 collided).
    for (let i = 0; i < n; i++) {
      if (rgba[i * 4 + 3] === 255) {
        const rgb = ((rgba[i * 4] << 16) | (rgba[i * 4 + 1] << 8) | rgba[i * 4 + 2]) >>> 0;
        if (rgb === transKey) { transKey = -1; break; }
      }
    }
  }
  return { opaque, grey, hist, transKey };
}

// ------------------------------------------------------------------ forms

// A form: { colorType, bpp, samples, plte (Buffer|null),
//           trns (Buffer|null), overhead } where overhead is the PNG
// framing bytes beyond the IDAT payload (57 + PLTE/tRNS chunk sizes).
function formOverhead(plte, trns) {
  let o = 57; // sig 8 + IHDR 25 + IDAT chunk hdr 12 + IEND 12
  if (plte) o += 12 + plte.length;
  if (trns) o += 12 + trns.length;
  return o;
}

function channelForm(rgba, info) {
  const n = rgba.length / 4;
  if (info.grey) {
    if (info.opaque) {
      const s = Buffer.alloc(n);
      for (let i = 0; i < n; i++) s[i] = rgba[i * 4];
      return { colorType: 0, bpp: 1, samples: s, plte: null, trns: null, overhead: formOverhead(null, null) };
    }
    if (info.transKey >= 0) {
      const s = Buffer.alloc(n);
      for (let i = 0; i < n; i++) s[i] = rgba[i * 4];
      // tRNS for grey is the 16-bit grey value, big-endian: [0x00, grey].
      const trns = Buffer.from([0, (info.transKey >> 16) & 0xff]);
      return { colorType: 0, bpp: 1, samples: s, plte: null, trns, overhead: formOverhead(null, trns) };
    }
    const s = Buffer.alloc(n * 2);
    for (let i = 0; i < n; i++) {
      s[i * 2] = rgba[i * 4];
      s[i * 2 + 1] = rgba[i * 4 + 3];
    }
    return { colorType: 4, bpp: 2, samples: s, plte: null, trns: null, overhead: formOverhead(null, null) };
  }
  if (info.opaque) {
    const s = Buffer.alloc(n * 3);
    for (let i = 0; i < n; i++) {
      s[i * 3] = rgba[i * 4];
      s[i * 3 + 1] = rgba[i * 4 + 1];
      s[i * 3 + 2] = rgba[i * 4 + 2];
    }
    return { colorType: 2, bpp: 3, samples: s, plte: null, trns: null, overhead: formOverhead(null, null) };
  }
  if (info.transKey >= 0) {
    const s = Buffer.alloc(n * 3);
    for (let i = 0; i < n; i++) {
      s[i * 3] = rgba[i * 4];
      s[i * 3 + 1] = rgba[i * 4 + 1];
      s[i * 3 + 2] = rgba[i * 4 + 2];
    }
    const r = (info.transKey >> 16) & 0xff;
    const g = (info.transKey >> 8) & 0xff;
    const b = info.transKey & 0xff;
    const trns = Buffer.from([0, r, 0, g, 0, b]);
    return { colorType: 2, bpp: 3, samples: s, plte: null, trns, overhead: formOverhead(null, trns) };
  }
  return { colorType: 6, bpp: 4, samples: Buffer.from(rgba), plte: null, trns: null, overhead: formOverhead(null, null) };
}

// Palette form. `order` is "count" or "luminance". Entries with
// alpha < 255 come first, sorted by alpha ascending, so the tRNS
// chunk stays short; opaque entries follow in the base order.
function paletteForm(rgba, info, order) {
  const entries = [];
  for (const [key, e] of info.hist) {
    entries.push({
      key,
      r: (key >>> 24) & 0xff,
      g: (key >>> 16) & 0xff,
      b: (key >>> 8) & 0xff,
      a: key & 0xff,
      count: e.count,
      first: e.first,
    });
  }
  if (order === "count") {
    entries.sort((x, y) => (y.count - x.count) || (x.first - y.first));
  } else if (order === "luminance") {
    const lum = (e) => 0.299 * e.r + 0.587 * e.g + 0.114 * e.b;
    entries.sort((x, y) => (lum(x) - lum(y)) || (x.first - y.first));
  }
  // order "first": entries are already in first-appearance order
  // (the histogram Map preserves insertion order), so no sort.
  const transparent = entries.filter((e) => e.a < 255);
  const opaque = entries.filter((e) => e.a === 255);
  transparent.sort((x, y) => (x.a - y.a) || (y.count - x.count) || (x.first - y.first));
  const ordered = transparent.concat(opaque);
  const indexOf = new Map();
  const plte = Buffer.alloc(ordered.length * 3);
  const alphas = Buffer.alloc(ordered.length);
  for (let i = 0; i < ordered.length; i++) {
    indexOf.set(ordered[i].key, i);
    plte[i * 3] = ordered[i].r;
    plte[i * 3 + 1] = ordered[i].g;
    plte[i * 3 + 2] = ordered[i].b;
    alphas[i] = ordered[i].a;
  }
  // tRNS is truncated after the last non-opaque entry.
  let trns = null;
  let lastNonOpaque = -1;
  for (let i = 0; i < ordered.length; i++) if (ordered[i].a < 255) lastNonOpaque = i;
  if (lastNonOpaque >= 0) trns = Buffer.from(alphas.subarray(0, lastNonOpaque + 1));
  const n = rgba.length / 4;
  const samples = Buffer.alloc(n);
  for (let i = 0; i < n; i++) {
    const key = (((rgba[i * 4] << 24) | (rgba[i * 4 + 1] << 16) | (rgba[i * 4 + 2] << 8) | rgba[i * 4 + 3]) >>> 0);
    samples[i] = indexOf.get(key);
  }
  return { colorType: 3, bpp: 1, samples, plte, trns, overhead: formOverhead(plte, trns) };
}

// ---------------------------------------------------------------- filters

// Filter one row (raw samples) against the previous raw row.
function filterRow(type, row, prev, bpp, out) {
  const n = row.length;
  if (type === 0) {
    out.set(row);
    return;
  }
  if (type === 1) {
    for (let i = 0; i < n; i++) {
      const a = i >= bpp ? row[i - bpp] : 0;
      out[i] = (row[i] - a) & 0xff;
    }
    return;
  }
  if (type === 2) {
    for (let i = 0; i < n; i++) {
      const b = prev ? prev[i] : 0;
      out[i] = (row[i] - b) & 0xff;
    }
    return;
  }
  if (type === 3) {
    for (let i = 0; i < n; i++) {
      const a = i >= bpp ? row[i - bpp] : 0;
      const b = prev ? prev[i] : 0;
      out[i] = (row[i] - ((a + b) >> 1)) & 0xff;
    }
    return;
  }
  // type 4 Paeth
  for (let i = 0; i < n; i++) {
    const a = i >= bpp ? row[i - bpp] : 0;
    const b = prev ? prev[i] : 0;
    const c = i >= bpp && prev ? prev[i - bpp] : 0;
    out[i] = (row[i] - paeth(a, b, c)) & 0xff;
  }
}

// Filter a whole form with one fixed filter per row.
function filterFixed(form, width, height, type) {
  const rowBytes = width * form.bpp;
  const out = Buffer.alloc(height * (rowBytes + 1));
  const tmp = Buffer.alloc(rowBytes);
  for (let y = 0; y < height; y++) {
    const row = form.samples.subarray(y * rowBytes, (y + 1) * rowBytes);
    const prev = y > 0 ? form.samples.subarray((y - 1) * rowBytes, y * rowBytes) : null;
    filterRow(type, row, prev, form.bpp, tmp);
    out[y * (rowBytes + 1)] = type;
    tmp.copy(out, y * (rowBytes + 1) + 1);
  }
  return out;
}

// Per-row filter assignment from an array of filter numbers.
function filterWithAssignment(form, width, height, assignment) {
  const rowBytes = width * form.bpp;
  const out = Buffer.alloc(height * (rowBytes + 1));
  const tmp = Buffer.alloc(rowBytes);
  for (let y = 0; y < height; y++) {
    const row = form.samples.subarray(y * rowBytes, (y + 1) * rowBytes);
    const prev = y > 0 ? form.samples.subarray((y - 1) * rowBytes, y * rowBytes) : null;
    const f = assignment[y];
    filterRow(f, row, prev, form.bpp, tmp);
    out[y * (rowBytes + 1)] = f;
    tmp.copy(out, y * (rowBytes + 1) + 1);
  }
  return out;
}

// Pairs heuristic: per row, try all five filters, keep the one with
// the fewest distinct adjacent byte pairs in the filtered row.
const PAIR_STAMP = new Uint32Array(65536);
let pairStampToken = 0;

function pairsAssignment(form, width, height) {
  const rowBytes = width * form.bpp;
  const assignment = new Uint8Array(height);
  const tmp = Buffer.alloc(rowBytes);
  for (let y = 0; y < height; y++) {
    const row = form.samples.subarray(y * rowBytes, (y + 1) * rowBytes);
    const prev = y > 0 ? form.samples.subarray((y - 1) * rowBytes, y * rowBytes) : null;
    let bestF = 0;
    let bestCount = Infinity;
    for (let f = 0; f <= 4; f++) {
      filterRow(f, row, prev, form.bpp, tmp);
      pairStampToken++;
      let distinct = 0;
      let prevByte = tmp[0];
      for (let i = 1; i < rowBytes; i++) {
        const k = (prevByte << 8) | tmp[i];
        if (PAIR_STAMP[k] !== pairStampToken) {
          PAIR_STAMP[k] = pairStampToken;
          distinct++;
        }
        prevByte = tmp[i];
      }
      if (distinct < bestCount) {
        bestCount = distinct;
        bestF = f;
      }
    }
    assignment[y] = bestF;
  }
  return assignment;
}

// Brute force: per row, try all five filters; cost of a trial is the
// size of deflateSync of that single row (filter byte + filtered bytes)
// at level 4 / memLevel 9 with the preceding 32 KiB of already-chosen
// filtered bytes as dictionary. First row: no dictionary.
function bruteAssignment(form, width, height) {
  const rowBytes = width * form.bpp;
  const rowLen = rowBytes + 1;
  const assignment = new Uint8Array(height);
  const chosen = Buffer.alloc(height * rowLen);
  const tmp = Buffer.alloc(rowBytes);
  const trial = Buffer.alloc(rowLen);
  for (let y = 0; y < height; y++) {
    const row = form.samples.subarray(y * rowBytes, (y + 1) * rowBytes);
    const prev = y > 0 ? form.samples.subarray((y - 1) * rowBytes, y * rowBytes) : null;
    const pos = y * rowLen;
    const dictStart = pos >= 32768 ? pos - 32768 : 0;
    const dict = pos > 0 ? chosen.subarray(dictStart, pos) : null;
    let bestF = 0;
    let bestCost = Infinity;
    for (let f = 0; f <= 4; f++) {
      filterRow(f, row, prev, form.bpp, tmp);
      trial[0] = f;
      tmp.copy(trial, 1);
      const opts = { level: 4, memLevel: 9 };
      if (dict) opts.dictionary = dict;
      const cost = zlib.deflateSync(trial, opts).length;
      if (cost < bestCost) {
        bestCost = cost;
        bestF = f;
      }
    }
    assignment[y] = bestF;
    // Re-filter with the winner into the chosen stream.
    filterRow(bestF, row, prev, form.bpp, tmp);
    chosen[pos] = bestF;
    tmp.copy(chosen, pos + 1);
  }
  return { assignment, filtered: chosen };
}

// ------------------------------------------------------- screen / finalise

function screenBytes(filtered, form) {
  return zlib.deflateSync(filtered, { level: 6, memLevel: 8 }).length + form.overhead;
}

// Re-compress one filtered stream under the finalist settings and
// return the smallest total (compressed + PNG overhead). A fourth
// setting, L9/m7/Z_FILTERED, used to run on the best-screened
// finalist (it won 222 bytes on i006 only); the phase-3 trim drops
// it — extraSetting is kept as a parameter but always false now.
function finaliseStream(filtered, form, extraSetting) {
  const settings = [
    { level: 9, memLevel: 8 },
    { level: 9, memLevel: 7 },
    { level: 9, memLevel: 8, strategy: zlib.constants.Z_FILTERED },
  ];
  if (extraSetting) {
    settings.push({ level: 9, memLevel: 7, strategy: zlib.constants.Z_FILTERED });
  }
  let best = null;
  for (const opts of settings) {
    const data = zlib.deflateSync(filtered, opts);
    const total = data.length + form.overhead;
    if (!best || total < best.total) best = { total, data };
  }
  return best;
}

// Block-split experiment (§3.5.1): one zlib stream, Z_SYNC_FLUSH at
// fixed row-group boundaries (fresh Huffman table per block, match
// window preserved). Returns the compressed bytes, or null on error.
function deflateSplit(filtered, rowLen, height, rowsPerBlock, opts) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result) => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };
    let def;
    try {
      def = zlib.createDeflate(opts);
    } catch (e) {
      done(null);
      return;
    }
    const chunks = [];
    def.on("data", (c) => chunks.push(c));
    def.on("error", () => done(null));
    def.on("end", () => done(Buffer.concat(chunks)));
    (async () => {
      try {
        for (let y = 0; y < height; y++) {
          const row = filtered.subarray(y * rowLen, (y + 1) * rowLen);
          if (!def.write(row)) {
            await new Promise((res) => def.once("drain", res));
          }
          if ((y + 1) % rowsPerBlock === 0 && y + 1 < height) {
            await new Promise((res, rej) => {
              def.flush(zlib.constants.Z_SYNC_FLUSH, (err) => {
                if (err) rej(err);
                else res();
              });
            });
          }
        }
        def.end();
      } catch (e) {
        done(null);
      }
    })();
  });
}

// ------------------------------------------------------------- PNG writer

function encodePng(width, height, form, idatData) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = form.colorType;
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter method
  ihdr[12] = 0; // interlace
  const parts = [PNG_SIG, chunk("IHDR", ihdr)];
  if (form.plte) parts.push(chunk("PLTE", form.plte));
  if (form.trns) parts.push(chunk("tRNS", form.trns));
  parts.push(chunk("IDAT", idatData));
  parts.push(chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(parts);
}

// House-baseline shape fallback: RGBA, every row Paeth, zlib level 9.
function baselinePng(width, height, rgba) {
  const form = { colorType: 6, bpp: 4, samples: rgba, plte: null, trns: null, overhead: 57 };
  const filtered = filterFixed(form, width, height, 4);
  const data = zlib.deflateSync(filtered, { level: 9, memLevel: 8 });
  return encodePng(width, height, form, data);
}

// ------------------------------------------------------------ per-image

async function processImage(inputPath, outputPath) {
  const inputBuf = fs.readFileSync(inputPath);
  let outBuf = null;
  try {
    const { width, height, rgba } = decodePng(inputBuf);
    const info = analyse(rgba);
    const paletteEligible = info.hist.size <= 256;
    const channel = channelForm(rgba, info);
    const candidates = []; // { form, filtered, total }

    function addCandidate(form, filtered) {
      candidates.push({ form, filtered, total: screenBytes(filtered, form) });
    }

    // Palette forms.
    let paletteBest = Infinity;
    if (paletteEligible) {
      const palCount = paletteForm(rgba, info, "count");
      addCandidate(palCount, filterFixed(palCount, width, height, 0));
      // Grey-palette brute dropped by the phase-3 trim (it never won
      // on practice once pairs ran on the same form); pairs is the
      // cheap search here, as on non-grey palettes.
      const p = pairsAssignment(palCount, width, height);
      addCandidate(palCount, filterWithAssignment(palCount, width, height, p));
      const palLum = paletteForm(rgba, info, "luminance");
      addCandidate(palLum, filterFixed(palLum, width, height, 0));
      // First-appearance palette ordering (§3.5.3): fixed-0 screen
      // only — cheap insurance; orderings differ by <=0.2% in practice.
      const palFirst = paletteForm(rgba, info, "first");
      addCandidate(palFirst, filterFixed(palFirst, width, height, 0));
      for (const c of candidates) if (c.total < paletteBest) paletteBest = c.total;
    }

    // Channel form: fixed filters first (screening), then pairs/brute
    // unless a palette exists, the image is not grey, and the channel
    // form is nowhere near the palette form (20% rule).
    for (const f of [0, 1, 2, 4]) {
      addCandidate(channel, filterFixed(channel, width, height, f));
    }
    let channelBestFixed = Infinity;
    for (const c of candidates) {
      if (c.form === channel && c.total < channelBestFixed) channelBestFixed = c.total;
    }
    const needChannelSearch =
      !paletteEligible || info.grey || channelBestFixed <= paletteBest * 1.2;
    if (needChannelSearch) {
      if (!paletteEligible || info.grey) {
        const p = pairsAssignment(channel, width, height);
        addCandidate(channel, filterWithAssignment(channel, width, height, p));
      }
      const b = bruteAssignment(channel, width, height);
      addCandidate(channel, b.filtered);
    }

    // Rank by screened total; first wins on ties (stable order).
    candidates.sort((a, b) => a.total - b.total);
    const finalists = candidates.slice(0, 2);

    // Finalise each finalist with the L9 settings sweep.
    let best = null; // { total, data, form }
    for (let fi = 0; fi < finalists.length; fi++) {
      const cand = finalists[fi];
      const fin = finaliseStream(cand.filtered, cand.form, false);
      if (!best || fin.total < best.total) {
        best = { total: fin.total, data: fin.data, form: cand.form, filtered: cand.filtered };
      }
    }

    // Block-split experiment on the winning stream only: try flush
    // every 180 rows and every 90 rows at the winning settings
    // (L9/m8/default). Keep only if it actually shrinks the file.
    const rowLen = width * best.form.bpp + 1;
    for (const rowsPerBlock of [180, 90]) {
      const split = await deflateSplit(best.filtered, rowLen, height, rowsPerBlock, {
        level: 9,
        memLevel: 8,
      });
      if (split && split.length + best.form.overhead < best.total) {
        best = { total: split.length + best.form.overhead, data: split, form: best.form, filtered: best.filtered };
      }
    }

    outBuf = encodePng(width, height, best.form, best.data);
    if (outBuf.length > 4194304) throw new Error("output over 4 MiB cap");
  } catch (e) {
    // Per-image fallback: baseline shape, else verbatim input copy.
    try {
      const { width, height, rgba } = decodePng(inputBuf);
      outBuf = baselinePng(width, height, rgba);
      if (outBuf.length > 4194304) throw new Error("baseline over cap");
    } catch (e2) {
      outBuf = Buffer.from(inputBuf);
    }
  }
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, outBuf);
}

// ---------------------------------------------------------------- driver

async function main() {
  const inputDir =
    process.argv[2] ||
    process.env.MAKEFUN_INPUT_DIR ||
    "/input";
  const outputDir =
    process.argv[3] ||
    process.env.MAKEFUN_OUTPUT_DIR ||
    "/output";
  fs.mkdirSync(outputDir, { recursive: true });
  const ids = fs
    .readdirSync(inputDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  const done = new Set();
  try {
    for (const id of ids) {
      const inPath = path.join(inputDir, id, "image.png");
      const outPath = path.join(outputDir, id, "image.png");
      if (!fs.existsSync(inPath)) continue;
      await processImage(inPath, outPath);
      done.add(id);
    }
  } catch (e) {
    // Catastrophic failure: fall back every not-yet-written instance.
    for (const id of ids) {
      if (done.has(id)) continue;
      const inPath = path.join(inputDir, id, "image.png");
      const outPath = path.join(outputDir, id, "image.png");
      if (!fs.existsSync(inPath)) continue;
      try {
        const inputBuf = fs.readFileSync(inPath);
        let outBuf;
        try {
          const { width, height, rgba } = decodePng(inputBuf);
          outBuf = baselinePng(width, height, rgba);
        } catch (e2) {
          outBuf = Buffer.from(inputBuf);
        }
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, outBuf);
        done.add(id);
      } catch (e3) {
        // Nothing more can be done for this instance.
      }
    }
  }
}

main().catch(() => {
  // Last-resort: never crash the process without attempting output.
  // (Per-image fallbacks above should already have covered the set.)
  process.exitCode = 1;
});
