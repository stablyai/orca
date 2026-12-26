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
  if (!isFastPathOn) {
    return cols - 1;
  }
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

/** Fills `codes` with the UTF-16 code unit of every cell and returns how many it read. */
export function readCellCodes(data: Uint32Array, codes: number[]): number {
  if (!isFastPathOn) {
    return 0;
  }
  const cols = codes.length;
  for (let i = 0, at = 0; i < cols; i++, at += 3) {
    codes[i] = data[at] & 0xFFFF;
  }
  return cols;
}

/** The same, and fills `indices` with the palette entry of every cell. */
export function readStyledCells(data: Uint32Array, codes: number[], palette: Uint32Array, indices: Uint8Array): number {
  const cols = readCellCodes(data, codes);
  let current = 0;
  let fg = palette[0];
  let bg = palette[1];
  for (let i = 0, at = 0; i < cols; i++, at += 3) {
    const cellFg = data[at + 1];
    const cellBg = data[at + 2];
    if (cellFg !== fg || cellBg !== bg) {
      fg = cellFg;
      bg = cellBg;
      current = 0;
      while (palette[current * 2] !== fg || palette[current * 2 + 1] !== bg) {
        current++;
      }
    }
    indices[i] = current;
  }
  return cols;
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

/** compact() for the common line in one style; false leaves the line untouched. */
export function packUniform(line: BufferLine, cols: number, noData: Uint32Array, noCombined: BufferLine['_combined'], noExtended: BufferLine['_extendedAttrs']): boolean {
  const data = line._data;
  if (
    !isFastPathOn
    || cols === 0
    || cols > MAX_TEXT_COLS
    || (data[2] & BgFlags.HAS_EXTENDED) !== 0
    || sameStyleEnd(data, 0, cols) !== cols
  ) {
    return false;
  }
  line._compactChars = isWideRun() ? utf16Text(data, cols) : latin1Text(data, cols);
  line._compactFg = data[1];
  line._compactBg = data[2];
  line._data = noData;
  line._combined = noCombined;
  line._extendedAttrs = noExtended;
  line._cache = '';
  line._cacheValid = false;
  return true;
}

/** Repeats a cell without extras; returns the first cell left to setCell(). */
export function fillCells(line: BufferLine, from: number, to: number, cell: ICellData): number {
  const content = cell.content;
  const bg = cell.bg;
  if (!isFastPathOn || from >= to || (content & Content.IS_COMBINED_MASK) !== 0 || (bg & BgFlags.HAS_EXTENDED) !== 0) {
    return from;
  }
  line._ensureUnpacked();
  fillPlainCells(line._data, from * 3, to * 3, content, cell.fg, bg);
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

/** Moves cells that have no combined text or extended attributes; false leaves the line untouched. */
export function movePlainCells(line: BufferLine, to: number, from: number, count: number, noCombined: BufferLine['_combined'], noExtended: BufferLine['_extendedAttrs']): boolean {
  if (!isFastPathOn || line._combined !== noCombined || line._extendedAttrs !== noExtended) {
    return false;
  }
  line._ensureUnpacked();
  line._data.copyWithin(to * 3, from * 3, (from + count) * 3);
  return true;
}
