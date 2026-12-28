/**
 * Copyright (c) 2018 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import { CharData, IAttributeData, IBufferLine, ICellData, IExtendedAttrs } from './Types';
import { AttributeData } from './AttributeData';
import { CellData } from './CellData';
import { Attributes, BgFlags, CHAR_DATA_ATTR_INDEX, CHAR_DATA_CHAR_INDEX, CHAR_DATA_WIDTH_INDEX, Content, NULL_CELL_CHAR, NULL_CELL_CODE, NULL_CELL_WIDTH, WHITESPACE_CELL_CHAR } from './Constants';
import { stringFromCodePoint } from '../input/TextDecoder';
import { isFastPathOn, type Int32 } from '../fast/FastPath';
import { compactStyle, fillCells, isWideRun, lastUsedCell, movePlainCells, packedText, packUniform, recordStyle, sameStyleEnd } from '../fast/LineCells';

// Buffer memory layout:
//
// [0]: content `uint32_t` - wcwidth(2) comb(1) codepoint(21)
// [1]: fg      `uint32_t` - flags(8) r(8) g(8) b(8)
// [2]: bg      `uint32_t` - flags(8) r(8) g(8) b(8)

const enum Constants {
  /** The number of 32 bit array indices taken by one cell. */
  CELL_INDICIES = 3,
  /** Factor when to cleanup underlying array buffer after shrinking. */
  CLEANUP_THRESHOLD = 2
}

/**
 * Cell member indices.
 *
 * Direct access:
 *    `content = data[column * Constants.CELL_INDICIES + Cell.CONTENT];`
 *    `fg = data[column * Constants.CELL_INDICIES + Cell.FG];`
 *    `bg = data[column * Constants.CELL_INDICIES + Cell.BG];`
 */
const enum Cell {
  CONTENT = 0,
  FG = 1, // currently simply holds all known attrs
  BG = 2  // currently unused
}


interface IExtendedAttrsExt extends IExtendedAttrs {
  _ext: number;
  _urlId: number;
}


export const DEFAULT_ATTR_DATA = Object.freeze(new AttributeData());

// Shared empty backing and canonical empty cell content (width = 1, codepoint = 0, fg = 0, bg = 0).
const EMPTY_LINE_DATA = new Uint32Array(0);
const DEFAULT_EMPTY_CONTENT = NULL_CELL_WIDTH << Content.WIDTH_SHIFT;
function trimSparseMap<T>(map: Map<number, T>, cols: number): Map<number, T> | undefined {
  for (const col of map.keys()) {
    if (col >= cols) {
      map.delete(col);
    }
  }
  return map.size > 0 ? map : undefined;
}

// Orca: a linked row fills every column, where a Map costs V8 several times an array's memory. No holes, no `delete`.
export class SparseCells<T> {
  private readonly _values: (T | undefined)[] = [];

  constructor(private _start: number) {}

  public get(col: number): T | undefined {
    return this._values[col - this._start];
  }

  public set(col: number, value: T): void {
    const values = this._values;
    if (col < this._start) {
      // Rebase once to column 0, so right-to-left writes stay linear.
      const shift = this._start;
      const old = values.length;
      for (let i = 0; i < shift; i++) {
        values.push(undefined);
      }
      values.copyWithin(shift, 0, old);
      values.fill(undefined, 0, shift);
      this._start = 0;
    }
    const offset = col - this._start;
    while (values.length < offset) {
      values.push(undefined);
    }
    if (offset === values.length) {
      values.push(value);
    } else {
      values[offset] = value;
    }
  }

  public trim(cols: number): this | undefined {
    const values = this._values;
    let end = Math.min(values.length, Math.max(0, cols - this._start));
    while (end > 0 && values[end - 1] === undefined) {
      end--;
    }
    values.length = end;
    return end > 0 ? this : undefined;
  }
}

export class CompactStyle {
  constructor(
    public readonly idx: Uint8Array,
    public readonly palette: Uint32Array
  ) {}
}

// Rare per-line data stored out-of-line behind bit flags so scrollback lines stay 64 bytes.
const $combinedMap = new WeakMap<BufferLine, Map<number, string>>();
const $cacheMap = new WeakMap<BufferLine, string>();

const enum LineFlag {
  IS_WRAPPED = 1,
  CACHE_VALID = 2,
  CACHE_TRIMMED = 4,
  HAS_COMBINED = 8,
  HAS_CACHE = 16
}

const MAX_COMPACT_PALETTE = 32;

// Orca: the caller has unpacked the row, invalidated its text cache and limited the run to this row.
export function writeAsciiCells(cells: Uint32Array, at: number, data: Uint32Array, start: number, end: number, fg: number, bg: number): number {
  let i = start;
  for (; i < end; i++) {
    const code = data[i];
    if (code < 0x20 || code > 0x7e) {
      break;
    }
    cells[at] = code | DEFAULT_EMPTY_CONTENT;
    cells[at + 1] = fg;
    cells[at + 2] = bg;
    at += 3;
  }
  return i - start;
}

// Work variables to avoid garbage collection
let $startIndex = 0;
const $workCell = new CellData();
const $extended = DEFAULT_ATTR_DATA.extended.clone() as IExtendedAttrsExt;
const $compactPalette = new Uint32Array(MAX_COMPACT_PALETTE * 2);

// One code unit per cell. Bound argument counts even for very wide terminals.
function compactText(codes: number[]): string {
  const block = 4096;
  if (codes.length <= block) {
    return String.fromCharCode.apply(null, codes);
  }
  let text = '';
  for (let offset = 0; offset < codes.length; offset += block) {
    text += String.fromCharCode(...codes.slice(offset, offset + block));
  }
  return text;
}

// Compact rows share immutable style data. Editing unpacks into private storage.
const splitIndices: (Uint8Array | undefined)[] = [];
const splitPalettes: (Uint32Array | undefined)[] = [];
const splitStyles: (CompactStyle | undefined)[] = [];
for (let i = 0; i < 256; i++) {
  splitIndices.push(undefined);
  splitStyles.push(undefined);
}
for (let i = 0; i < 64; i++) {
  splitPalettes.push(undefined);
}

function getSplitIndices(cols: number, split: number): Uint8Array {
  const slot = (cols + 31 * split) & 255;
  const cached = splitIndices[slot];
  // Each entry contains one run of zeros followed by one run of ones.
  if (cached && cached.length === cols && cached[split - 1] === 0 && cached[split] === 1) {
    return cached;
  }
  const indices = new Uint8Array(cols).fill(1, split);
  splitIndices[slot] = indices;
  return indices;
}

function getSplitPalette(): Uint32Array {
  const slot = ($compactPalette[0] ^ $compactPalette[2]) & 63;
  const cached = splitPalettes[slot];
  if (cached && cached[0] === $compactPalette[0] && cached[1] === $compactPalette[1] &&
      cached[2] === $compactPalette[2] && cached[3] === $compactPalette[3]) {
    return cached;
  }
  const palette = $compactPalette.slice(0, 4);
  splitPalettes[slot] = palette;
  return palette;
}

function getSplitStyle(cols: number, split: number): CompactStyle {
  const idx = getSplitIndices(cols, split);
  const pal = getSplitPalette();
  const slot = (cols + 31 * split + pal[0] + pal[2]) & 255;
  const cached = splitStyles[slot];
  if (cached && cached.idx === idx && cached.palette === pal) {
    return cached;
  }
  const style = new CompactStyle(idx, pal);
  splitStyles[slot] = style;
  return style;
}


/**
 * Typed array based bufferline implementation.
 *
 * There are 2 ways to insert data into the cell buffer:
 * - `setCellFromCodepoint` + `addCodepointToCell`
 *   Use these for data that is already UTF32.
 *   Used during normal input in `InputHandler` for faster buffer access.
 * - `setCell`
 *   This method takes a CellData object and stores the data in the buffer.
 *   Use `CellData.fromCharData` to create the CellData object (e.g. from JS string).
 *
 * To retrieve data from the buffer use either one of the primitive methods
 * (if only one particular value is needed) or `loadCell`. For `loadCell` in a loop
 * memory allocs / GC pressure can be greatly reduced by reusing the CellData object.
 */
export class BufferLine implements IBufferLine {
  public _data: Uint32Array;
  /** Single-width scrollback cells, one UTF-16 code unit each (zero for empty). */
  public _compactChars: string | null = null;
  /** Shared style table when a compacted line has >1 distinct (fg, bg) pair; null when uniform. */
  public _compactStyle: CompactStyle | null = null;
  /** Sparse map; lazily allocated and only read when `HAS_EXTENDED` is set in `_data`. */
  public _extendedAttrs: SparseCells<IExtendedAttrs> | undefined = undefined; // Orca: V8 init; stripped for Bun AOT in typed-source.mjs.
  public length: Int32;
  public _flags: Int32 = 0;
  public _compactFg: Int32 = 0;
  public _compactBg: Int32 = 0;

  // INTERNAL - if modifying, use Buffer.setWrapped.
  // WARNING - this field is likely to be removed or made private
  public get _isWrapped(): boolean {
    return (this._flags & LineFlag.IS_WRAPPED) !== 0;
  }

  public set _isWrapped(value: boolean) {
    this._flags = (value ? (this._flags | LineFlag.IS_WRAPPED) : (this._flags & ~LineFlag.IS_WRAPPED)) | 0;
  }

  public get isWrapped(): boolean {
    return (this._flags & LineFlag.IS_WRAPPED) !== 0;
  }

  /** line text cache */
  public get _cacheValid(): boolean {
    return (this._flags & LineFlag.CACHE_VALID) !== 0;
  }

  public set _cacheValid(value: boolean) {
    this._flags = (value ? (this._flags | LineFlag.CACHE_VALID) : (this._flags & ~LineFlag.CACHE_VALID)) | 0;
  }

  public get _cache(): string {
    return $cacheMap.get(this) ?? '';
  }

  public set _cache(value: string) {
    if (value.length === 0) {
      if (this._flags & LineFlag.HAS_CACHE) {
        $cacheMap.delete(this);
        this._flags = (this._flags & ~LineFlag.HAS_CACHE) | 0;
      }
    } else {
      $cacheMap.set(this, value);
      this._flags = (this._flags | LineFlag.HAS_CACHE) | 0;
    }
  }

  protected get _cacheTrimmed(): boolean {
    return (this._flags & LineFlag.CACHE_TRIMMED) !== 0;
  }

  protected set _cacheTrimmed(value: boolean) {
    this._flags = (value ? (this._flags | LineFlag.CACHE_TRIMMED) : (this._flags & ~LineFlag.CACHE_TRIMMED)) | 0;
  }

  public _clearCombinedAndCache(): void {
    const flags = this._flags;
    if (flags & LineFlag.HAS_COMBINED) {
      $combinedMap.delete(this);
    }
    if (flags & LineFlag.HAS_CACHE) {
      $cacheMap.delete(this);
    }
    this._flags = (flags & ~(LineFlag.CACHE_VALID | LineFlag.HAS_COMBINED | LineFlag.HAS_CACHE)) | 0;
  }

  private _setCombined(index: number, value: string): void {
    let combined = (this._flags & LineFlag.HAS_COMBINED) ? $combinedMap.get(this) : undefined;
    if (combined === undefined) {
      combined = new Map<number, string>();
      $combinedMap.set(this, combined);
      this._flags = (this._flags | LineFlag.HAS_COMBINED) | 0;
    }
    combined.set(index, value);
  }

  constructor(
    cols: number,
    fillCellData?: ICellData,
    isWrapped: boolean = false
  ) {
    this.length = cols | 0;
    this._flags = isWrapped ? LineFlag.IS_WRAPPED : 0;
    this._data = cols === 0 ? EMPTY_LINE_DATA : new Uint32Array(cols * Constants.CELL_INDICIES);
    if (cols > 0) {
      const cell = fillCellData ?? CellData.fromCharData([0, NULL_CELL_CHAR, NULL_CELL_WIDTH, NULL_CELL_CODE]);
      for (let i = __HEADLESS_FAST_PATH__ ? fillCells(this, 0, cols, cell) : 0; i < cols; ++i) {
        this.setCell(i, cell);
      }
    }
  }

  /**
   * Compact a line once it scrolls off the viewport into scrollback:
   * - Blank lines release `_data` to `EMPTY_LINE_DATA`.
   * - Single-width Latin-1/BMP lines with <= 32 distinct (fg, bg) pairs pack into
   *   1-3 bytes/cell (`_compactChars` + optional `_compactStyle`), cutting memory 3.7x-12x.
   * - Wide/combining/extended lines trim trailing default empty cells from `_data`.
   * Readers handle compacted lines directly in O(1); writers unpack on demand.
   */
  public compact(): void {
    if (this._compactChars !== null) {
      const len = Math.min(this.length, this._compactChars.length);
      if (len === 0) {
        this._compactChars = null;
        this._compactStyle = null;
        this._compactFg = 0;
        this._compactBg = 0;
      } else if (this._compactStyle !== null && this._compactStyle.idx.byteLength < this._compactStyle.idx.buffer.byteLength) {
        this._compactStyle = new CompactStyle(new Uint8Array(this._compactStyle.idx.subarray(0, len)), this._compactStyle.palette);
      }
      if (this._flags & (LineFlag.CACHE_VALID | LineFlag.HAS_CACHE)) {
        if (this._flags & LineFlag.HAS_CACHE) {
          $cacheMap.delete(this);
        }
        this._flags = (this._flags & ~(LineFlag.CACHE_VALID | LineFlag.HAS_CACHE)) | 0;
      }
      return;
    }
    const storedCols = Math.min(this.length, (this._data.length / Constants.CELL_INDICIES) | 0);
    let lastUsed = storedCols - 1;
    if (__HEADLESS_FAST_PATH__ && isFastPathOn) {
      lastUsed = lastUsedCell(this._data, storedCols);
    } else {
      while (lastUsed >= 0) {
        const idx = lastUsed * Constants.CELL_INDICIES;
        if (
          this._data[idx + Cell.CONTENT] !== DEFAULT_EMPTY_CONTENT ||
          this._data[idx + Cell.FG] !== 0 ||
          this._data[idx + Cell.BG] !== 0
        ) {
          break;
        }
        lastUsed--;
      }
    }
    const usedCols = lastUsed + 1;
    if (usedCols === 0) {
      this._data = EMPTY_LINE_DATA;
      this._extendedAttrs = undefined;
      if (this._flags & (LineFlag.CACHE_VALID | LineFlag.HAS_COMBINED | LineFlag.HAS_CACHE)) {
        this._clearCombinedAndCache();
      }
      return;
    } else {
      // Reject a trailing wide glyph or combining mark before scanning a long plain prefix.
      const last = lastUsed * Constants.CELL_INDICIES;
      let canPack = (this._data[last + Cell.CONTENT] & ~0xFFFF) === DEFAULT_EMPTY_CONTENT &&
        !(this._data[last + Cell.BG] & BgFlags.HAS_EXTENDED);
      let firstRunEnd = 0;
      if (__HEADLESS_FAST_PATH__ && canPack) {
        firstRunEnd = packUniform(this, usedCols, EMPTY_LINE_DATA);
        if (firstRunEnd === usedCols) {
          return;
        }
        canPack = (this._data[firstRunEnd * Constants.CELL_INDICIES] & ~0xFFFF) === DEFAULT_EMPTY_CONTENT;
      }
      let needsU16 = false;
      let paletteCount = 0;
      let lastPalIdx = -1;
      let split = 0; // Zero for uniform, positive for one transition, negative for more.
      let lastFg = 0;
      let lastBg = 0;
      for (let i = canPack ? 0 : usedCols; i < usedCols; i++) {
        const idx = i * Constants.CELL_INDICIES;
        const content = this._data[idx + Cell.CONTENT];
        const bg = this._data[idx + Cell.BG];
        if (
          (bg & BgFlags.HAS_EXTENDED) !== 0 ||
          (content & ~0xFFFF) !== DEFAULT_EMPTY_CONTENT
        ) {
          canPack = false;
          break;
        }
        if ((content & 0xFF00) !== 0) {
          needsU16 = true;
        }
        const fg = this._data[idx + Cell.FG];
        if (lastPalIdx < 0 || fg !== lastFg || bg !== lastBg) {
          let found = -1;
          for (let p = 0; p < paletteCount; p++) {
            const pi = p * 2;
            if ($compactPalette[pi] === fg && $compactPalette[pi + 1] === bg) {
              found = p;
              break;
            }
          }
          if (found < 0) {
            if (paletteCount === MAX_COMPACT_PALETTE) {
              canPack = false;
              break;
            }
            found = paletteCount++;
            $compactPalette[found * 2] = fg;
            $compactPalette[found * 2 + 1] = bg;
          }
          split = split === 0 ? i : -1;
          lastPalIdx = found;
          lastFg = fg;
          lastBg = bg;
        }
        if (__HEADLESS_FAST_PATH__ && isFastPathOn) {
          const end = i === 0 && firstRunEnd ? firstRunEnd : sameStyleEnd(this._data, i | 0, usedCols | 0);
          recordStyle(i, end, lastPalIdx);
          i = end - 1;
          needsU16 = needsU16 || isWideRun();
        }
      }
      const charsBytes = needsU16 ? usedCols * 2 : usedCols;
      const attrBytes = paletteCount > 1 ? usedCols + paletteCount * 8 : 0;
      if (canPack && (charsBytes + attrBytes) * 2 <= this._data.byteLength) {
        const text = __HEADLESS_FAST_PATH__ ? packedText(this._data, usedCols, needsU16) : null;
        const singleSplit = split > 0 && usedCols <= 256;
        if (__HEADLESS_FAST_PATH__ && text !== null) {
          this._compactChars = text;
          this._compactStyle = paletteCount > 1 ? compactStyle(usedCols, $compactPalette, paletteCount) : null;
          this._compactFg = paletteCount > 1 ? 0 : ($compactPalette[0] | 0);
          this._compactBg = paletteCount > 1 ? 0 : ($compactPalette[1] | 0);
        } else if (paletteCount === 1 || singleSplit) {
          const chars = new Array<number>(usedCols);
          for (let i = 0; i < usedCols; i++) {
            chars[i] = this._data[i * Constants.CELL_INDICIES + Cell.CONTENT] & 0xFFFF;
          }
          this._compactChars = compactText(chars);
          this._compactStyle = singleSplit ? getSplitStyle(usedCols, split) : null;
          this._compactFg = singleSplit ? 0 : ($compactPalette[0] | 0);
          this._compactBg = singleSplit ? 0 : ($compactPalette[1] | 0);
        } else {
          const chars = new Array<number>(usedCols);
          const attrIdx = new Uint8Array(usedCols);
          const palette = $compactPalette.slice(0, paletteCount * 2);
          let curPal = 0;
          let curFg = palette[0];
          let curBg = palette[1];
          for (let i = 0; i < usedCols; i++) {
            const idx = i * Constants.CELL_INDICIES;
            chars[i] = this._data[idx + Cell.CONTENT] & 0xFFFF;
            const fg = this._data[idx + Cell.FG];
            const bg = this._data[idx + Cell.BG];
            if (fg !== curFg || bg !== curBg) {
              for (let p = 0; p < paletteCount; p++) {
                const pi = p * 2;
                if (palette[pi] === fg && palette[pi + 1] === bg) {
                  curPal = p;
                  curFg = fg;
                  curBg = bg;
                  break;
                }
              }
            }
            attrIdx[i] = curPal;
          }
          this._compactChars = compactText(chars);
          this._compactStyle = new CompactStyle(attrIdx, palette);
          this._compactFg = 0;
          this._compactBg = 0;
        }
        this._data = EMPTY_LINE_DATA;
        this._extendedAttrs = undefined;
        if (this._flags & (LineFlag.CACHE_VALID | LineFlag.HAS_COMBINED | LineFlag.HAS_CACHE)) {
          this._clearCombinedAndCache();
        }
        return;
      } else if (usedCols * Constants.CELL_INDICIES < this._data.length && usedCols * 4 <= this.length * 3) {
        this._data = this._data.slice(0, usedCols * Constants.CELL_INDICIES);
      }
    }
    if (this._flags & (LineFlag.CACHE_VALID | LineFlag.HAS_CACHE)) {
      if (this._flags & LineFlag.HAS_CACHE) {
        $cacheMap.delete(this);
      }
      this._flags = (this._flags & ~(LineFlag.CACHE_VALID | LineFlag.HAS_CACHE)) | 0;
    }
  }

  private _getCompactFg(index: number): number {
    const style = this._compactStyle;
    return style !== null ? style.palette[style.idx[index] * 2] : (this._compactFg >>> 0);
  }

  private _getCompactBg(index: number): number {
    const style = this._compactStyle;
    return style !== null ? style.palette[style.idx[index] * 2 + 1] : (this._compactBg >>> 0);
  }

  /** Expand a compacted scrollback line back to `this.length` cells before mutating it. */
  public _ensureUnpacked(): void {
    const target = this.length * Constants.CELL_INDICIES;
    if (this._compactChars !== null) {
      const data = new Uint32Array(target);
      const chars = this._compactChars;
      const style = this._compactStyle;
      const limit = Math.min(this.length, chars.length);
      if (style !== null) {
        const attrIdx = style.idx;
        const palette = style.palette;
        for (let i = 0; i < limit; i++) {
          const idx = i * Constants.CELL_INDICIES;
          const pi = attrIdx[i] * 2;
          data[idx + Cell.CONTENT] = DEFAULT_EMPTY_CONTENT | chars.charCodeAt(i);
          data[idx + Cell.FG] = palette[pi];
          data[idx + Cell.BG] = palette[pi + 1];
        }
      } else {
        const fg = this._compactFg >>> 0;
        const bg = this._compactBg >>> 0;
        for (let i = 0; i < limit; i++) {
          const idx = i * Constants.CELL_INDICIES;
          data[idx + Cell.CONTENT] = DEFAULT_EMPTY_CONTENT | chars.charCodeAt(i);
          data[idx + Cell.FG] = fg;
          data[idx + Cell.BG] = bg;
        }
      }
      for (let i = limit * Constants.CELL_INDICIES; i < target; i += Constants.CELL_INDICIES) {
        data[i + Cell.CONTENT] = DEFAULT_EMPTY_CONTENT;
      }
      this._data = data;
      this._compactChars = null;
      this._compactStyle = null;
      this._compactFg = 0;
      this._compactBg = 0;
      return;
    }
    if (this._data.length >= target) {
      return;
    }
    const data = new Uint32Array(target);
    data.set(this._data);
    for (let i = this._data.length; i < target; i += Constants.CELL_INDICIES) {
      data[i + Cell.CONTENT] = DEFAULT_EMPTY_CONTENT;
    }
    this._data = data;
  }

  /**
   * Get cell data CharData.
   * @deprecated
   */
  public get(index: number): CharData {
    if (this._compactChars !== null) {
      if ((index >>> 0) >= this._compactChars.length) {
        return [0, '', NULL_CELL_WIDTH, 0];
      }
      const cp = this._compactChars.charCodeAt(index);
      return [this._getCompactFg(index), cp ? stringFromCodePoint(cp) : '', NULL_CELL_WIDTH, cp];
    }
    const startIndex = index * Constants.CELL_INDICIES;
    if (startIndex >= this._data.length) {
      return [0, '', NULL_CELL_WIDTH, 0];
    }
    const content = this._data[startIndex + Cell.CONTENT];
    const cp = content & Content.CODEPOINT_MASK;
    const combined = (content & Content.IS_COMBINED_MASK) ? ($combinedMap.get(this)!.get(index) ?? '') : '';
    return [
      this._data[startIndex + Cell.FG],
      (content & Content.IS_COMBINED_MASK)
        ? combined
        : (cp) ? stringFromCodePoint(cp) : '',
      content >> Content.WIDTH_SHIFT,
      (content & Content.IS_COMBINED_MASK)
        ? combined.charCodeAt(combined.length - 1)
        : cp
    ];
  }

  /**
   * Set cell data from CharData.
   * @deprecated
   */
  public set(index: number, value: CharData): void {
    this._ensureUnpacked();
    this._flags = (this._flags & ~LineFlag.CACHE_VALID) | 0;
    this._data[index * Constants.CELL_INDICIES + Cell.FG] = value[CHAR_DATA_ATTR_INDEX];
    if (value[CHAR_DATA_CHAR_INDEX].length > 1) {
      this._setCombined(index, value[1]);
      this._data[index * Constants.CELL_INDICIES + Cell.CONTENT] = index | Content.IS_COMBINED_MASK | (value[CHAR_DATA_WIDTH_INDEX] << Content.WIDTH_SHIFT);
    } else {
      this._data[index * Constants.CELL_INDICIES + Cell.CONTENT] = value[CHAR_DATA_CHAR_INDEX].charCodeAt(0) | (value[CHAR_DATA_WIDTH_INDEX] << Content.WIDTH_SHIFT);
    }
  }

  /**
   * primitive getters
   * use these when only one value is needed, otherwise use `loadCell`
   */
  public getWidth(index: number): number {
    if (this._compactChars !== null) {
      return NULL_CELL_WIDTH;
    }
    const startIndex = index * Constants.CELL_INDICIES;
    return startIndex < this._data.length ? this._data[startIndex + Cell.CONTENT] >> Content.WIDTH_SHIFT : NULL_CELL_WIDTH;
  }

  /** Test whether content has width. */
  public hasWidth(index: number): number {
    if (this._compactChars !== null) {
      return DEFAULT_EMPTY_CONTENT;
    }
    const startIndex = index * Constants.CELL_INDICIES;
    return startIndex < this._data.length ? this._data[startIndex + Cell.CONTENT] & Content.WIDTH_MASK : DEFAULT_EMPTY_CONTENT;
  }

  /** Get FG cell component. */
  public getFg(index: number): number {
    if (this._compactChars !== null) {
      return (index >>> 0) < this._compactChars.length ? this._getCompactFg(index) : 0;
    }
    const startIndex = index * Constants.CELL_INDICIES;
    return startIndex < this._data.length ? this._data[startIndex + Cell.FG] : 0;
  }

  /** Get BG cell component. */
  public getBg(index: number): number {
    if (this._compactChars !== null) {
      return (index >>> 0) < this._compactChars.length ? this._getCompactBg(index) : 0;
    }
    const startIndex = index * Constants.CELL_INDICIES;
    return startIndex < this._data.length ? this._data[startIndex + Cell.BG] : 0;
  }

  /**
   * Test whether contains any chars.
   * Basically an empty has no content, but other cells might differ in FG/BG
   * from real empty cells.
   */
  public hasContent(index: number): number {
    if (this._compactChars !== null) {
      return (index >>> 0) < this._compactChars.length ? this._compactChars.charCodeAt(index) : 0;
    }
    const startIndex = index * Constants.CELL_INDICIES;
    return startIndex < this._data.length ? this._data[startIndex + Cell.CONTENT] & Content.HAS_CONTENT_MASK : 0;
  }

  /**
   * Get codepoint of the cell.
   * To be in line with `code` in CharData this either returns
   * a single UTF32 codepoint or the last codepoint of a combined string.
   */
  public getCodePoint(index: number): number {
    if (this._compactChars !== null) {
      return (index >>> 0) < this._compactChars.length ? this._compactChars.charCodeAt(index) : 0;
    }
    const startIndex = index * Constants.CELL_INDICIES;
    if (startIndex >= this._data.length) {
      return 0;
    }
    const content = this._data[startIndex + Cell.CONTENT];
    if (content & Content.IS_COMBINED_MASK) {
      const combined = $combinedMap.get(this)!.get(index)!;
      return combined.charCodeAt(combined.length - 1);
    }
    return content & Content.CODEPOINT_MASK;
  }

  /** Test whether the cell contains a combined string. */
  public isCombined(index: number): number {
    if (this._compactChars !== null) {
      return 0;
    }
    const startIndex = index * Constants.CELL_INDICIES;
    return startIndex < this._data.length ? this._data[startIndex + Cell.CONTENT] & Content.IS_COMBINED_MASK : 0;
  }

  /** Returns the string content of the cell. */
  public getString(index: number): string {
    if (this._compactChars !== null) {
      if ((index >>> 0) >= this._compactChars.length) {
        return '';
      }
      const cp = this._compactChars.charCodeAt(index);
      return cp ? stringFromCodePoint(cp) : '';
    }
    const startIndex = index * Constants.CELL_INDICIES;
    if (startIndex >= this._data.length) {
      return '';
    }
    const content = this._data[startIndex + Cell.CONTENT];
    if (content & Content.IS_COMBINED_MASK) {
      return $combinedMap.get(this)!.get(index)!;
    }
    if (content & Content.CODEPOINT_MASK) {
      return stringFromCodePoint(content & Content.CODEPOINT_MASK);
    }
    // return empty string for empty cells
    return '';
  }

  /** Get state of protected flag. */
  public isProtected(index: number): number {
    if (this._compactChars !== null) {
      return (index >>> 0) < this._compactChars.length ? this._getCompactBg(index) & BgFlags.PROTECTED : 0;
    }
    const startIndex = index * Constants.CELL_INDICIES;
    return startIndex < this._data.length ? this._data[startIndex + Cell.BG] & BgFlags.PROTECTED : 0;
  }

  /**
   * Load data at `index` into `cell`. This is used to access cells in a way that's more friendly
   * to GC as it significantly reduced the amount of new objects/references needed.
   */
  public loadCell(index: number, cell: ICellData): ICellData {
    if (this._compactChars !== null) {
      if ((index >>> 0) < this._compactChars.length) {
        cell.content = DEFAULT_EMPTY_CONTENT | this._compactChars.charCodeAt(index);
        const style = this._compactStyle;
        if (style !== null) {
          const pi = style.idx[index] * 2;
          cell.fg = style.palette[pi];
          cell.bg = style.palette[pi + 1];
        } else {
          cell.fg = this._compactFg >>> 0;
          cell.bg = this._compactBg >>> 0;
        }
      } else {
        cell.content = DEFAULT_EMPTY_CONTENT;
        cell.fg = 0;
        cell.bg = 0;
      }
      cell.combinedData = '';
      $extended._ext = 0;
      $extended._urlId = 0;
      $extended.payload = undefined;
      cell.extended = $extended;
      return cell;
    }
    $startIndex = index * Constants.CELL_INDICIES;
    if ($startIndex >= this._data.length) {
      cell.content = DEFAULT_EMPTY_CONTENT;
      cell.fg = 0;
      cell.bg = 0;
      cell.combinedData = '';
      $extended._ext = 0;
      $extended._urlId = 0;
      $extended.payload = undefined;
      cell.extended = $extended;
      return cell;
    }
    cell.content = this._data[$startIndex + Cell.CONTENT];
    cell.fg = this._data[$startIndex + Cell.FG];
    cell.bg = this._data[$startIndex + Cell.BG];
    if (cell.content & Content.IS_COMBINED_MASK) {
      cell.combinedData = $combinedMap.get(this)!.get(index)!;
    } else {
      cell.combinedData = '';
    }
    cell.extended = this.getExtended(index);
    return cell;
  }

  /**
   * Convenience wrapper around loadCell, used by public API.
   */
  public getCell(x: number, cell?: ICellData): ICellData | undefined {
    if (x < 0 || x >= this.length) {
      return undefined;
    }

    if (cell) {
      this.loadCell(x, cell);
      return cell;
    }
    return this.loadCell(x, new CellData());
  }

  public getExtended(index: number): IExtendedAttrs {
    $startIndex = index * Constants.CELL_INDICIES;
    if ($startIndex < this._data.length && (this._data[$startIndex + Cell.BG] & BgFlags.HAS_EXTENDED)) {
      return this._extendedAttrs!.get(index)!;
    }
    // Do not mutate cell.extended in place: it may still reference this line's map entry from a
    // prior loadCell into a reused CellData (e.g. $workCell during insert/delete).
    // We use $extended as blueprint and reset the internals
    // mimicking the ctor to avoid a new allocation.
    $extended._ext = 0;
    $extended._urlId = 0;
    $extended.payload = undefined;
    return $extended;
  }

  /**
   * Set data at `index` to `cell`.
   */
  public setCell(index: number, cell: ICellData): void {
    this._ensureUnpacked();
    this._flags = (this._flags & ~LineFlag.CACHE_VALID) | 0;
    if (cell.content & Content.IS_COMBINED_MASK) {
      this._setCombined(index, cell.combinedData);
    }
    if (cell.bg & BgFlags.HAS_EXTENDED) {
      (this._extendedAttrs ??= new SparseCells<IExtendedAttrs>(index)).set(index, cell.extended);
    }
    this._data[index * Constants.CELL_INDICIES + Cell.CONTENT] = cell.content;
    this._data[index * Constants.CELL_INDICIES + Cell.FG] = cell.fg;
    this._data[index * Constants.CELL_INDICIES + Cell.BG] = cell.bg;
  }

  /**
   * Set cell data from input handler.
   * Since the input handler see the incoming chars as UTF32 codepoints,
   * it gets an optimized access method.
   */
  public setCellFromCodepoint(index: number, codePoint: number, width: number, attrs: IAttributeData): void {
    this._ensureUnpacked();
    this._flags = (this._flags & ~LineFlag.CACHE_VALID) | 0;
    if (attrs.bg & BgFlags.HAS_EXTENDED) {
      (this._extendedAttrs ??= new SparseCells<IExtendedAttrs>(index)).set(index, attrs.extended);
    }
    const $idx = index * Constants.CELL_INDICIES;
    this._data[$idx + Cell.CONTENT] = codePoint | (width << Content.WIDTH_SHIFT);
    this._data[$idx + Cell.FG] = attrs.fg;
    this._data[$idx + Cell.BG] = attrs.bg;
  }

  /**
   * Add a codepoint to a cell from input handler.
   * During input stage combining chars with a width of 0 follow and stack
   * onto a leading char. Since we already set the attrs
   * by the previous `setDataFromCodePoint` call, we can omit it here.
   */
  public addCodepointToCell(index: number, codePoint: number, width: number): void {
    this._ensureUnpacked();
    this._flags = (this._flags & ~LineFlag.CACHE_VALID) | 0;
    let content = this._data[index * Constants.CELL_INDICIES + Cell.CONTENT];
    if (content & Content.IS_COMBINED_MASK) {
      // we already have a combined string, simply add
      const combined = $combinedMap.get(this)!;
      combined.set(index, combined.get(index)! + stringFromCodePoint(codePoint));
    } else {
      if (content & Content.CODEPOINT_MASK) {
        // normal case for combining chars:
        //  - move current leading char + new one into combined string
        //  - set combined flag
        const baseCodePoint = content & Content.CODEPOINT_MASK;
        this._setCombined(index, stringFromCodePoint(baseCodePoint) + stringFromCodePoint(codePoint));
        content &= ~Content.CODEPOINT_MASK; // set codepoint in buffer to 0
        content |= Content.IS_COMBINED_MASK;
      } else {
        // should not happen - we actually have no data in the cell yet
        // simply set the data in the cell buffer with a width of 1
        content = codePoint | (1 << Content.WIDTH_SHIFT);
      }
    }
    if (width) {
      content &= ~Content.WIDTH_MASK;
      content |= width << Content.WIDTH_SHIFT;
    }
    this._data[index * Constants.CELL_INDICIES + Cell.CONTENT] = content;
  }

  public insertCells(pos: number, n: number, fillCellData: ICellData): void {
    this._flags = (this._flags & ~LineFlag.CACHE_VALID) | 0;
    pos %= this.length;

    // handle fullwidth at pos: reset cell one to the left if pos is second cell of a wide char
    if (pos && this.getWidth(pos - 1) === 2) {
      this.setCellFromCodepoint(pos - 1, 0, 1, fillCellData);
    }

    if (n < this.length - pos) {
      for (let i = __HEADLESS_FAST_PATH__ && movePlainCells(this, pos + n, pos, this.length - pos - n) ? -1 : this.length - pos - n - 1; i >= 0; --i) {
        this.setCell(pos + n + i, this.loadCell(pos + i, $workCell));
      }
      for (let i = __HEADLESS_FAST_PATH__ ? fillCells(this, pos, pos + n, fillCellData) - pos : 0; i < n; ++i) {
        this.setCell(pos + i, fillCellData);
      }
    } else {
      for (let i = __HEADLESS_FAST_PATH__ ? fillCells(this, pos, this.length, fillCellData) : pos; i < this.length; ++i) {
        this.setCell(i, fillCellData);
      }
    }

    // handle fullwidth at line end: reset last cell if it is first cell of a wide char
    if (this.getWidth(this.length - 1) === 2) {
      this.setCellFromCodepoint(this.length - 1, 0, 1, fillCellData);
    }
  }

  public deleteCells(pos: number, n: number, fillCellData: ICellData): void {
    this._flags = (this._flags & ~LineFlag.CACHE_VALID) | 0;
    pos %= this.length;
    if (n < this.length - pos) {
      for (let i = __HEADLESS_FAST_PATH__ && movePlainCells(this, pos, pos + n, this.length - pos - n) ? this.length : 0; i < this.length - pos - n; ++i) {
        this.setCell(pos + i, this.loadCell(pos + n + i, $workCell));
      }
      for (let i = __HEADLESS_FAST_PATH__ ? fillCells(this, this.length - n, this.length, fillCellData) : this.length - n; i < this.length; ++i) {
        this.setCell(i, fillCellData);
      }
    } else {
      for (let i = __HEADLESS_FAST_PATH__ ? fillCells(this, pos, this.length, fillCellData) : pos; i < this.length; ++i) {
        this.setCell(i, fillCellData);
      }
    }

    // handle fullwidth at pos:
    // - reset pos-1 if wide char
    // - reset pos if width==0 (previous second cell of a wide char)
    if (pos && this.getWidth(pos - 1) === 2) {
      this.setCellFromCodepoint(pos - 1, 0, 1, fillCellData);
    }
    if (this.getWidth(pos) === 0 && !this.hasContent(pos)) {
      this.setCellFromCodepoint(pos, 0, 1, fillCellData);
    }
  }

  public replaceCells(start: number, end: number, fillCellData: ICellData, respectProtect: boolean = false): void {
    this._flags = (this._flags & ~LineFlag.CACHE_VALID) | 0;
    // full branching on respectProtect==true, hopefully getting fast JIT for standard case
    if (respectProtect) {
      if (start && this.getWidth(start - 1) === 2 && !this.isProtected(start - 1)) {
        this.setCellFromCodepoint(start - 1, 0, 1, fillCellData);
      }
      if (end < this.length && this.getWidth(end - 1) === 2 && !this.isProtected(end)) {
        this.setCellFromCodepoint(end, 0, 1, fillCellData);
      }
      while (start < end  && start < this.length) {
        if (!this.isProtected(start)) {
          this.setCell(start, fillCellData);
        }
        start++;
      }
      return;
    }

    // handle fullwidth at start: reset cell one to the left if start is second cell of a wide char
    if (start && this.getWidth(start - 1) === 2) {
      this.setCellFromCodepoint(start - 1, 0, 1, fillCellData);
    }
    // handle fullwidth at last cell + 1: reset to empty cell if it is second part of a wide char
    if (end < this.length && this.getWidth(end - 1) === 2) {
      this.setCellFromCodepoint(end, 0, 1, fillCellData);
    }

    if (__HEADLESS_FAST_PATH__) {
      start = fillCells(this, start, Math.min(end, this.length), fillCellData);
    }
    while (start < end  && start < this.length) {
      this.setCell(start++, fillCellData);
    }
  }

  /**
   * Resize BufferLine to `cols` filling excess cells with `fillCellData`.
   * The underlying array buffer will not change if there is still enough space
   * to hold the new buffer line data.
   * Returns a boolean indicating, whether a `cleanupMemory` call would free
   * excess memory (true after shrinking > Constants.CLEANUP_THRESHOLD).
   */
  public resize(cols: number, fillCellData: ICellData): boolean {
    this._flags = (this._flags & ~LineFlag.CACHE_VALID) | 0;
    if (cols === this.length) {
      if (this._compactChars !== null) {
        return this._compactStyle !== null &&
          this._compactStyle.idx.byteLength * Constants.CLEANUP_THRESHOLD < this._compactStyle.idx.buffer.byteLength;
      }
      return this._data.length * 4 * Constants.CLEANUP_THRESHOLD < this._data.buffer.byteLength;
    }
    const uint32Cells = cols * Constants.CELL_INDICIES;
    if (cols > this.length) {
      if (
        (this._compactChars !== null || this._data.length < this.length * Constants.CELL_INDICIES) &&
        fillCellData.content === DEFAULT_EMPTY_CONTENT &&
        fillCellData.fg === 0 &&
        fillCellData.bg === 0
      ) {
        // Widening a compacted scrollback line with default empty cells needs no allocation.
        this.length = cols | 0;
        return false;
      }
      this._ensureUnpacked();
      if (this._data.buffer.byteLength >= uint32Cells * 4) {
        // optimization: avoid alloc and data copy if buffer has enough room
        this._data = new Uint32Array(this._data.buffer, 0, uint32Cells);
      } else {
        // slow path: new alloc and full data copy
        const data = new Uint32Array(uint32Cells);
        data.set(this._data);
        this._data = data;
      }
      for (let i = this.length; i < cols; ++i) {
        this.setCell(i, fillCellData);
      }
    } else if (this._compactChars !== null) {
      if (cols < this._compactChars.length) {
        // Own the shortened text so a narrow pane can release the original row.
        const codes = new Array<number>(cols);
        for (let i = 0; i < cols; i++) {
          codes[i] = this._compactChars.charCodeAt(i);
        }
        this._compactChars = compactText(codes);
        if (this._compactStyle !== null) {
          this._compactStyle = new CompactStyle(this._compactStyle.idx.subarray(0, cols), this._compactStyle.palette);
        }
      }
      this.length = cols | 0;
      return this._compactStyle !== null &&
        this._compactStyle.idx.byteLength * Constants.CLEANUP_THRESHOLD < this._compactStyle.idx.buffer.byteLength;
    } else {
      // optimization: just shrink the view on existing buffer
      if (uint32Cells < this._data.length) {
        this._data = this._data.subarray(0, uint32Cells);
      }
      // Remove any cut off combined data
      if (this._flags & LineFlag.HAS_COMBINED) {
        const combined = $combinedMap.get(this);
        if (combined !== undefined && trimSparseMap(combined, cols) === undefined) {
          $combinedMap.delete(this);
          this._flags = (this._flags & ~LineFlag.HAS_COMBINED) | 0;
        }
      }
      if (this._extendedAttrs !== undefined) {
        this._extendedAttrs = this._extendedAttrs.trim(cols);
      }
      // handle fullwidth at line end: reset last cell if it is first cell of a wide char
      if (cols && this.getWidth(cols - 1) === 2) {
        this.setCellFromCodepoint(cols - 1, 0, 1, fillCellData);
      }
    }
    this.length = cols | 0;
    return uint32Cells * 4 * Constants.CLEANUP_THRESHOLD < this._data.buffer.byteLength;
  }

  /**
   * Cleanup underlying array buffer.
   * A cleanup will be triggered if the array buffer exceeds the actual used
   * memory by a factor of Constants.CLEANUP_THRESHOLD.
   * Returns 0 or 1 indicating whether a cleanup happened.
   */
  public cleanupMemory(): number {
    if (this._compactChars !== null) {
      if (
        this._compactStyle !== null &&
        this._compactStyle.idx.byteLength * Constants.CLEANUP_THRESHOLD < this._compactStyle.idx.buffer.byteLength
      ) {
        this._compactStyle = new CompactStyle(new Uint8Array(this._compactStyle.idx), this._compactStyle.palette);
        return 1;
      }
      return 0;
    }
    if (this._data.length * 4 * Constants.CLEANUP_THRESHOLD < this._data.buffer.byteLength) {
      const data = new Uint32Array(this._data.length);
      data.set(this._data);
      this._data = data;
      return 1;
    }
    return 0;
  }

  /** fill a line with fillCharData */
  public fill(fillCellData: ICellData, respectProtect: boolean = false): void {
    this._flags = (this._flags & ~LineFlag.CACHE_VALID) | 0;
    // full branching on respectProtect==true, hopefully getting fast JIT for standard case
    if (respectProtect) {
      for (let i = 0; i < this.length; ++i) {
        if (!this.isProtected(i)) {
          this.setCell(i, fillCellData);
        }
      }
      return;
    }
    this._extendedAttrs = undefined;
    this._clearCombinedAndCache();
    if (
      (this._compactChars !== null || this._data.length < this.length * Constants.CELL_INDICIES) &&
      fillCellData.content === DEFAULT_EMPTY_CONTENT &&
      fillCellData.fg === 0 &&
      fillCellData.bg === 0
    ) {
      this._compactChars = null;
      this._compactStyle = null;
      this._compactFg = 0;
      this._compactBg = 0;
      this._data = EMPTY_LINE_DATA;
      return;
    }
    this._ensureUnpacked();
    for (let i = __HEADLESS_FAST_PATH__ ? fillCells(this, 0, this.length, fillCellData) : 0; i < this.length; ++i) {
      this.setCell(i, fillCellData);
    }
  }

  public resetForScroll(blank: BufferLine, outgoing: BufferLine | undefined): void {
    if (outgoing && outgoing !== this) {
      const cells = outgoing._data;
      outgoing.compact();
      // Only transfer a released, full-size allocation. copyFrom overwrites every cell.
      if (outgoing._data === EMPTY_LINE_DATA && cells.length === blank._data.length &&
          cells.byteLength === cells.buffer.byteLength) {
        this._data = cells;
      }
    }
    this.copyFrom(blank, true);
  }

  /** alter to a full copy of line  */
  public copyFrom(line: BufferLine, blank?: boolean): void {
    if (line._compactChars !== null) {
      this._compactChars = line._compactChars;
      this._compactStyle = line._compactStyle;
      this._compactFg = line._compactFg;
      this._compactBg = line._compactBg;
      this._data = EMPTY_LINE_DATA;
      this.length = line.length;
      this._extendedAttrs = undefined;
      if (this._flags & (LineFlag.CACHE_VALID | LineFlag.HAS_COMBINED | LineFlag.HAS_CACHE)) {
        this._clearCombinedAndCache();
      }
      this._flags = (line._flags & LineFlag.IS_WRAPPED) | 0;
      return;
    }
    this._compactChars = null;
    this._compactStyle = null;
    this._compactFg = 0;
    this._compactBg = 0;
    if (this._data.length !== line._data.length) {
      this._data = line._data.length === 0 ? EMPTY_LINE_DATA : new Uint32Array(line._data);
    } else if (this._data.length > 0) {
      // use high speed copy if lengths are equal
      this._data.set(line._data);
    }
    this.length = line.length;
    if (blank) {
      // a blank line may never hold combined or extended attrs,
      // thus we can skip handling them
      this._extendedAttrs = undefined;
      if (this._flags & (LineFlag.CACHE_VALID | LineFlag.HAS_COMBINED | LineFlag.HAS_CACHE)) {
        this._clearCombinedAndCache();
      }
      this._flags = (line._flags & LineFlag.IS_WRAPPED) | 0;
    } else if (line !== this) {
      if (this._flags & (LineFlag.CACHE_VALID | LineFlag.HAS_COMBINED | LineFlag.HAS_CACHE)) {
        this._clearCombinedAndCache();
      }
      this._flags = (line._flags & LineFlag.IS_WRAPPED) | 0;
      this._copySparseMapsFrom(line);
    }
  }

  /** create a new clone */
  public clone(blank?: boolean): IBufferLine {
    const newLine = new BufferLine(0, undefined, false);
    if (this._compactChars !== null) {
      newLine._compactChars = this._compactChars;
      newLine._compactStyle = this._compactStyle;
      newLine._compactFg = this._compactFg;
      newLine._compactBg = this._compactBg;
      newLine._data = EMPTY_LINE_DATA;
      newLine.length = this.length;
      newLine._flags = (this._flags & LineFlag.IS_WRAPPED) | 0;
      return newLine;
    }
    newLine._data = this._data.length === 0 ? EMPTY_LINE_DATA : new Uint32Array(this._data);
    newLine.length = this.length;
    newLine._flags = (this._flags & LineFlag.IS_WRAPPED) | 0;
    if (!blank) {
      // a blank line may never hold combined or extended attrs,
      // thus we can skip handling them
      newLine._copySparseMapsFrom(this);
    }
    return newLine;
  }

  public getTrimmedLength(): number {
    if (this._compactChars !== null) {
      for (let i = Math.min(this.length, this._compactChars.length) - 1; i >= 0; --i) {
        if (this._compactChars.charCodeAt(i)) {
          return i + 1;
        }
      }
      return 0;
    }
    for (let i = Math.min(this.length, (this._data.length / Constants.CELL_INDICIES) | 0) - 1; i >= 0; --i) {
      if ((this._data[i * Constants.CELL_INDICIES + Cell.CONTENT] & Content.HAS_CONTENT_MASK)) {
        return i + (this._data[i * Constants.CELL_INDICIES + Cell.CONTENT] >> Content.WIDTH_SHIFT);
      }
    }
    return 0;
  }

  // Orca: each code unit of a serialization run must reproduce one cell with the first cell's style.
  public getSameStyleText(start: number, limit: number): string | undefined {
    if (start + 1 >= limit) {
      return;
    }
    const chars = this._compactChars;
    if (chars !== null) {
      if (!chars.charCodeAt(start)) {
        return;
      }
      const style = this._compactStyle;
      if (style === null) {
        const nul = chars.indexOf('\x00', start + 1);
        const end = nul !== -1 && nul < limit ? nul : limit;
        return end > start + 1 ? chars.slice(start, end) : undefined;
      }
      const styles = style.idx;
      const startStyle = styles[start];
      let end = start + 1;
      while (end < limit && styles[end] === startStyle && chars.charCodeAt(end)) {
        end++;
      }
      return end > start + 1 ? chars.slice(start, end) : undefined;
    }
    const data = this._data;
    const at = start * Constants.CELL_INDICIES;
    const fg = data[at + Cell.FG];
    const bg = data[at + Cell.BG];
    if (bg & BgFlags.HAS_EXTENDED) {
      return;
    }
    let text = '';
    for (let i = at; i < limit * Constants.CELL_INDICIES; i += Constants.CELL_INDICIES) {
      const content = data[i];
      if ((content & ~0xFFFF) !== DEFAULT_EMPTY_CONTENT || !(content & 0xFFFF) ||
          data[i + Cell.FG] !== fg || data[i + Cell.BG] !== bg) {
        break;
      }
      text += String.fromCharCode(content & 0xFFFF);
    }
    return text.length > 1 ? text : undefined;
  }

  public mayHaveExtendedAttrs(): boolean {
    return this._extendedAttrs !== undefined;
  }

  // Orca: compact and trimmed rows omit only default trailing blanks.
  public getStoredLength(): number {
    return this._compactChars !== null ? this._compactChars.length : this._data.length / Constants.CELL_INDICIES;
  }

  public getNoBgTrimmedLength(): number {
    if (this._compactChars !== null) {
      const limit = Math.min(this.length, this._compactChars.length);
      const style = this._compactStyle;
      if (style === null) {
        if ((this._compactBg >>> 0) & Attributes.CM_MASK) {
          return limit;
        }
        for (let i = limit - 1; i >= 0; --i) {
          if (this._compactChars.charCodeAt(i)) {
            return i + 1;
          }
        }
        return 0;
      }
      const attrIdx = style.idx;
      const palette = style.palette;
      for (let i = limit - 1; i >= 0; --i) {
        if (this._compactChars.charCodeAt(i) || (palette[attrIdx[i] * 2 + 1] & Attributes.CM_MASK)) {
          return i + 1;
        }
      }
      return 0;
    }
    for (let i = Math.min(this.length, (this._data.length / Constants.CELL_INDICIES) | 0) - 1; i >= 0; --i) {
      if ((this._data[i * Constants.CELL_INDICIES + Cell.CONTENT] & Content.HAS_CONTENT_MASK) || (this._data[i * Constants.CELL_INDICIES + Cell.BG] & Attributes.CM_MASK)) {
        return i + (this._data[i * Constants.CELL_INDICIES + Cell.CONTENT] >> Content.WIDTH_SHIFT);
      }
    }
    return 0;
  }

  public copyCellsFrom(src: BufferLine, srcCol: number, destCol: number, length: number, applyInReverse: boolean): void {
    // A narrower reflow copies the unchanged prefix of the first line onto itself.
    if (src === this && destCol === srcCol) {
      return;
    }
    this._ensureUnpacked();
    this._flags = (this._flags & ~LineFlag.CACHE_VALID) | 0;
    if (src._compactChars !== null) {
      const chars = src._compactChars;
      const charsLen = chars.length;
      const style = src._compactStyle;
      const uniformFg = src._compactFg >>> 0;
      const uniformBg = src._compactBg >>> 0;
      if (applyInReverse) {
        for (let cell = length - 1; cell >= 0; cell--) {
          const sCol = srcCol + cell;
          const dIdx = (destCol + cell) * Constants.CELL_INDICIES;
          if ((sCol >>> 0) < charsLen) {
            this._data[dIdx + Cell.CONTENT] = DEFAULT_EMPTY_CONTENT | chars.charCodeAt(sCol);
            if (style !== null) {
              const pi = style.idx[sCol] * 2;
              this._data[dIdx + Cell.FG] = style.palette[pi];
              this._data[dIdx + Cell.BG] = style.palette[pi + 1];
            } else {
              this._data[dIdx + Cell.FG] = uniformFg;
              this._data[dIdx + Cell.BG] = uniformBg;
            }
          } else {
            this._data[dIdx + Cell.CONTENT] = DEFAULT_EMPTY_CONTENT;
            this._data[dIdx + Cell.FG] = 0;
            this._data[dIdx + Cell.BG] = 0;
          }
        }
      } else {
        for (let cell = 0; cell < length; cell++) {
          const sCol = srcCol + cell;
          const dIdx = (destCol + cell) * Constants.CELL_INDICIES;
          if ((sCol >>> 0) < charsLen) {
            this._data[dIdx + Cell.CONTENT] = DEFAULT_EMPTY_CONTENT | chars.charCodeAt(sCol);
            if (style !== null) {
              const pi = style.idx[sCol] * 2;
              this._data[dIdx + Cell.FG] = style.palette[pi];
              this._data[dIdx + Cell.BG] = style.palette[pi + 1];
            } else {
              this._data[dIdx + Cell.FG] = uniformFg;
              this._data[dIdx + Cell.BG] = uniformBg;
            }
          } else {
            this._data[dIdx + Cell.CONTENT] = DEFAULT_EMPTY_CONTENT;
            this._data[dIdx + Cell.FG] = 0;
            this._data[dIdx + Cell.BG] = 0;
          }
        }
      }
      return;
    }
    const srcData = src._data;
    const srcLen = srcData.length;
    if (applyInReverse) {
      for (let cell = length - 1; cell >= 0; cell--) {
        const sIdx = (srcCol + cell) * Constants.CELL_INDICIES;
        const dIdx = (destCol + cell) * Constants.CELL_INDICIES;
        if (sIdx < srcLen) {
          this._data[dIdx + Cell.CONTENT] = srcData[sIdx + Cell.CONTENT];
          this._data[dIdx + Cell.FG] = srcData[sIdx + Cell.FG];
          this._data[dIdx + Cell.BG] = srcData[sIdx + Cell.BG];
          this._copyCellMapsFrom(src, srcCol + cell, destCol + cell);
        } else {
          this._data[dIdx + Cell.CONTENT] = DEFAULT_EMPTY_CONTENT;
          this._data[dIdx + Cell.FG] = 0;
          this._data[dIdx + Cell.BG] = 0;
        }
      }
    } else {
      for (let cell = 0; cell < length; cell++) {
        const sIdx = (srcCol + cell) * Constants.CELL_INDICIES;
        const dIdx = (destCol + cell) * Constants.CELL_INDICIES;
        if (sIdx < srcLen) {
          this._data[dIdx + Cell.CONTENT] = srcData[sIdx + Cell.CONTENT];
          this._data[dIdx + Cell.FG] = srcData[sIdx + Cell.FG];
          this._data[dIdx + Cell.BG] = srcData[sIdx + Cell.BG];
          this._copyCellMapsFrom(src, srcCol + cell, destCol + cell);
        } else {
          this._data[dIdx + Cell.CONTENT] = DEFAULT_EMPTY_CONTENT;
          this._data[dIdx + Cell.FG] = 0;
          this._data[dIdx + Cell.BG] = 0;
        }
      }
    }
  }

  /**
   * Translates the buffer line to a string. Caching only applies to canonical full-line translation
   * requests (regardless of `trimRight` value).
   *
   * @param trimRight Whether to trim any empty cells on the right.
   * @param startCol The column to start the string (0-based inclusive).
   * @param endCol The column to end the string (0-based exclusive).
   * @param outColumns if specified, this array will be filled with column numbers such that
   * `returnedString[i]` is displayed at `outColumns[i]` column. `outColumns[returnedString.length]`
   * is where the character following `returnedString` will be displayed.
   *
   * When a single cell is translated to multiple UTF-16 code units (e.g. surrogate pair) in the
   * returned string, the corresponding entries in `outColumns` will have the same column number.
   */
  public translateToString(trimRight?: boolean, startCol?: number, endCol?: number, outColumns?: number[]): string {
    const isCanonical = (startCol === undefined || startCol === 0) && endCol === undefined && outColumns === undefined;
    if (isCanonical && this._cacheValid && trimRight === this._cacheTrimmed) {
      return this._cache;
    }
    startCol = startCol ?? 0;
    endCol = endCol ?? this.length;
    if (trimRight) {
      endCol = Math.min(endCol, this.getTrimmedLength());
    }
    if (outColumns) {
      outColumns.length = 0;
    }
    if (
      this._compactChars !== null && !outColumns && startCol === 0 &&
      endCol === this._compactChars.length && !this._compactChars.includes('\x00')
    ) {
      return this._compactChars;
    }
    const cellContents: string[] = [];
    if (this._compactChars !== null) {
      const chars = this._compactChars;
      const charsLen = chars.length;
      while (startCol < endCol) {
        const cp = (startCol >>> 0) < charsLen ? chars.charCodeAt(startCol) : 0;
        const text = cp ? String.fromCharCode(cp) : WHITESPACE_CELL_CHAR;
        cellContents.push(text);
        if (outColumns) {
          outColumns.push(startCol);
        }
        startCol += 1;
      }
    } else {
      const dataLen = this._data.length;
      while (startCol < endCol) {
        const idx = startCol * Constants.CELL_INDICIES;
        const content = idx < dataLen ? this._data[idx + Cell.CONTENT] : DEFAULT_EMPTY_CONTENT;
        const cp = content & Content.CODEPOINT_MASK;
        const chars = (content & Content.IS_COMBINED_MASK) ? $combinedMap.get(this)!.get(startCol)! : (cp) ? stringFromCodePoint(cp) : WHITESPACE_CELL_CHAR;
        cellContents.push(chars);
        if (outColumns) {
          for (let i = 0; i < chars.length; ++i) {
            outColumns.push(startCol);
          }
        }
        startCol += (content >> Content.WIDTH_SHIFT) || 1; // always advance by at least 1
      }
    }
    if (outColumns) {
      outColumns.push(startCol);
    }
    const result = cellContents.join('');
    if (isCanonical) {
      $cacheMap.set(this, result);
      this._flags = (trimRight
        ? (this._flags | LineFlag.CACHE_VALID | LineFlag.CACHE_TRIMMED | LineFlag.HAS_CACHE)
        : ((this._flags | LineFlag.CACHE_VALID | LineFlag.HAS_CACHE) & ~LineFlag.CACHE_TRIMMED)) | 0;
    }
    return result;
  }

  /** Copy sparse map entries for a single cell when `_data` flags require them. */
  private _copyCellMapsFrom(src: BufferLine, srcCol: number, destCol: number): void {
    const srcStart = srcCol * Constants.CELL_INDICIES;
    if (srcStart >= src._data.length) {
      return;
    }
    if (src._data[srcStart + Cell.CONTENT] & Content.IS_COMBINED_MASK) {
      this._setCombined(destCol, $combinedMap.get(src)!.get(srcCol)!);
    }
    if (src._data[srcStart + Cell.BG] & BgFlags.HAS_EXTENDED) {
      (this._extendedAttrs ??= new SparseCells<IExtendedAttrs>(destCol)).set(destCol, src._extendedAttrs!.get(srcCol)!);
    }
  }

  /** Rebuild sparse maps from another line, keyed only by `_data` flags. */
  private _copySparseMapsFrom(line: BufferLine): void {
    this._extendedAttrs = undefined;
    if (this._flags & LineFlag.HAS_COMBINED) {
      $combinedMap.delete(this);
      this._flags = (this._flags & ~LineFlag.HAS_COMBINED) | 0;
    }
    if ((line._flags & LineFlag.HAS_COMBINED) === 0 && line._extendedAttrs === undefined) {
      return;
    }
    const limit = Math.min(line.length, (line._data.length / Constants.CELL_INDICIES) | 0);
    for (let i = 0; i < limit; i++) {
      this._copyCellMapsFrom(line, i, i);
    }
  }
}
