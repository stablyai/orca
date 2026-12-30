/**
 * Orca's fast path for headless terminals; see "Fast path" in the package README.
 * @license MIT
 */

import type { BufferLine } from '../buffer/BufferLine';
import type { ICellData } from '../buffer/Types';
import { BgFlags, Content } from '../buffer/Constants';
import { isFastPathOn } from './FastPath';

// While the fast path is off, each function called from BufferLine.ts leaves all the work to xterm's own loop.

// A cell is three numbers: content, fg, bg. See BufferLine.ts.
const EMPTY_CONTENT = 0x400000;

// Buffer turns bytes into a string in one native call.
declare const Buffer: {
  allocUnsafeSlow(size: number): Uint8Array & { latin1Slice(start: number, end: number): string };
  from(memory: ArrayBufferLike): { ucs2Slice(start: number, end: number): string };
};
const MAX_TEXT_COLS = 1024;
const $latin1 = Buffer.allocUnsafeSlow(MAX_TEXT_COLS);
const $utf16Codes = new Uint16Array(MAX_TEXT_COLS);
const $utf16 = Buffer.from($utf16Codes.buffer);

/** Bits set in any code of the last run sameStyleEnd() walked. */
let $runBits = 0;

/** Last cell that is not blank, or -1. */
export function lastUsedCell(data: Uint32Array, cols: number): number {
  let i = cols * 3 - 3;
  while (i >= 0 && ((data[i] ^ EMPTY_CONTENT) | data[i + 1] | data[i + 2]) === 0) {
    i -= 3;
  }
  return i / 3 | 0;
}

/** One Latin-1 byte per cell; needs cols <= MAX_TEXT_COLS. */
function latin1Text(data: Uint32Array, cols: number): string {
  const bytes = $latin1;
  for (let i = 0, at = 0; i < cols; i++, at += 3) {
    bytes[i] = data[at];
  }
  return bytes.latin1Slice(0, cols);
}

/** One UTF-16 code unit per cell; needs cols <= MAX_TEXT_COLS. */
function utf16Text(data: Uint32Array, cols: number): string {
  const codes = $utf16Codes;
  for (let i = 0, at = 0; i < cols; i++, at += 3) {
    codes[i] = data[at];
  }
  return $utf16.ucs2Slice(0, cols * 2);
}

// Repeated log formats share immutable style arrays. Bound the cache independently of the session count.
const $indices = new Uint8Array(MAX_TEXT_COLS);
let $styleHash = 0;
const indexCache: (Uint8Array | undefined)[] = [];
const paletteCache: (Uint32Array | undefined)[] = [];

export function recordStyle(from: number, end: number, index: number): void {
  if (end <= MAX_TEXT_COLS) {
    $styleHash = ((from === 0 ? 0 : $styleHash * 31) + end * 7 + index) | 0;
    $indices.fill(index, from, end);
  }
}

export function compactIndices(cols: number): Uint8Array {
  const slot = ($styleHash ^ ($styleHash >>> 16)) & 255;
  const cached = indexCache[slot];
  if (cached && cached.length === cols) {
    let i = 0;
    while (i < cols && cached[i] === $indices[i]) {
      i++;
    }
    if (i === cols) {
      return cached;
    }
  }
  const indices = $indices.slice(0, cols);
  indexCache[slot] = indices;
  return indices;
}

export function compactPalette(palette: Uint32Array, count: number): Uint32Array {
  const length = count * 2;
  let hash = 0;
  for (let i = 0; i < length; i++) {
    hash = (hash * 31 + palette[i]) | 0;
  }
  const slot = (hash ^ (hash >>> 16)) & 255;
  const cached = paletteCache[slot];
  if (cached && cached.length === length) {
    let i = 0;
    while (i < length && cached[i] === palette[i]) {
      i++;
    }
    if (i === length) {
      return cached;
    }
  }
  const colors = palette.slice(0, length);
  paletteCache[slot] = colors;
  return colors;
}

export function packedText(data: Uint32Array, cols: number, wide: boolean): string | null {
  return isFastPathOn && cols <= MAX_TEXT_COLS ? (wide ? utf16Text(data, cols) : latin1Text(data, cols)) : null;
}

/** End of the packable run that shares the colors of cell `from`. */
export function sameStyleEnd(data: Uint32Array, from: number, to: number): number {
  const fg = data[from * 3 + 1];
  const bg = data[from * 3 + 2];
  let bits = 0;
  let i = from;
  for (let at = from * 3; i < to; i++, at += 3) {
    const content = data[at];
    if (data[at + 1] !== fg || data[at + 2] !== bg || (content & ~0xFFFF) !== EMPTY_CONTENT) {
      break;
    }
    bits |= content;
  }
  $runBits = bits;
  return i;
}

/** Whether the last run sameStyleEnd() walked has a code above Latin-1. */
export function isWideRun(): boolean {
  return ($runBits & 0xFF00) !== 0;
}

/** Pack a uniform row, or return the length of its packable prefix without changing the line. */
export function packUniform(line: BufferLine, cols: number, noData: Uint32Array): number {
  const data = line._data;
  if (!isFastPathOn || cols > MAX_TEXT_COLS || (data[2] & BgFlags.HAS_EXTENDED)) {
    return 0;
  }
  const end = sameStyleEnd(data, 0, cols);
  if (end < cols) {
    return end;
  }
  line._compactChars = isWideRun() ? utf16Text(data, cols) : latin1Text(data, cols);
  line._compactFg = data[1];
  line._compactBg = data[2];
  line._data = noData;
  line._combined = undefined;
  line._extendedAttrs = undefined;
  line._cache = '';
  line._cacheValid = false;
  return cols;
}

/** Repeats a cell without extras; returns the first cell left to setCell(). */
export function fillCells(line: BufferLine, from: number, to: number, cell: ICellData): number {
  const content = cell.content;
  const bg = cell.bg;
  if (!isFastPathOn || from >= to || (content & Content.IS_COMBINED_MASK) !== 0 || (bg & BgFlags.HAS_EXTENDED) !== 0) {
    return from;
  }
  line._ensureUnpacked();
  fillPlainCells(line._data, from * 3, to * 3, content | 0, cell.fg | 0, bg | 0);
  return to;
}

// Separate because AOT keeps typed parameters unboxed in the loop.
function fillPlainCells(data: Uint32Array, from: number, to: number, content: number, fg: number, bg: number): void {
  for (let i = from; i < to; i += 3) {
    data[i] = content;
    data[i + 1] = fg;
    data[i + 2] = bg;
  }
}

/** Run of non-empty same-style BMP cells as one native-allocated string, or undefined for 0-1 cells. */
export function sameStyleText(data: Uint32Array, start: number, limit: number): string | undefined {
  const maxCols = Math.min(limit, (data.length / 3) | 0);
  const at = start * 3;
  const endAt = maxCols * 3;
  if (at + 3 >= endAt) {
    return undefined;
  }
  const fg = data[at + 1];
  const bg = data[at + 2];
  if (bg & BgFlags.HAS_EXTENDED) {
    return undefined;
  }
  let bits = 0;
  let count = 0;
  const bytes = $latin1;
  for (let i = at; i < endAt; i += 3) {
    const content = data[i];
    if ((content & ~0xFFFF) !== EMPTY_CONTENT || !(content & 0xFFFF) || data[i + 1] !== fg || data[i + 2] !== bg) {
      break;
    }
    if (count < MAX_TEXT_COLS) {
      bytes[count] = content;
    }
    bits |= content;
    count++;
  }
  if (count <= 1) {
    return undefined;
  }
  if (count <= MAX_TEXT_COLS) {
    if ((bits & 0xFF00) === 0) {
      return bytes.latin1Slice(0, count);
    }
    const codes = $utf16Codes;
    for (let c = 0, p = at; c < count; c++, p += 3) {
      codes[c] = data[p];
    }
    return $utf16.ucs2Slice(0, count * 2);
  }
  let out = '';
  let offset = at;
  let remaining = count;
  if ((bits & 0xFF00) === 0) {
    out = bytes.latin1Slice(0, MAX_TEXT_COLS);
    offset += MAX_TEXT_COLS * 3;
    remaining -= MAX_TEXT_COLS;
  }
  while (remaining > 0) {
    const chunk = remaining > MAX_TEXT_COLS ? MAX_TEXT_COLS : remaining;
    if ((bits & 0xFF00) === 0) {
      for (let c = 0; c < chunk; c++, offset += 3) {
        bytes[c] = data[offset];
      }
      out += bytes.latin1Slice(0, chunk);
    } else {
      const codes = $utf16Codes;
      for (let c = 0; c < chunk; c++, offset += 3) {
        codes[c] = data[offset];
      }
      out += $utf16.ucs2Slice(0, chunk * 2);
    }
    remaining -= chunk;
  }
  return out;
}

/** Moves cells that have no combined text or extended attributes; false leaves the line untouched. */
export function movePlainCells(line: BufferLine, to: number, from: number, count: number): boolean {
  if (!isFastPathOn || line._combined !== undefined || line._extendedAttrs !== undefined) {
    return false;
  }
  line._ensureUnpacked();
  line._data.copyWithin(to * 3, from * 3, (from + count) * 3);
  return true;
}
