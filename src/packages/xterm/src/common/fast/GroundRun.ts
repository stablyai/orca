/**
 * Orca's fast path for headless terminals; see "Fast path" in the package README.
 * @license MIT
 */

import type { IDirtyRowTracker, InputHandler } from '../InputHandler';
import type { AttributeData } from '../buffer/AttributeData';
import { type BufferLine, writeAsciiCells } from '../buffer/BufferLine';
import { EscapeSequenceParser } from '../parser/EscapeSequenceParser';
import type { IBufferService, ICharsetService, ICoreService, IOptionsService, IUnicodeService } from '../services/Services';
import type { ICharset } from '../Types';
import { BgFlags, FgFlags } from '../buffer/Constants';
import { CHARSETS, DEFAULT_CHARSET } from '../data/Charsets';
import { KITTY_PLACEHOLDER } from '../KittyPlaceholder';

/** What the parser hands to print(); the run goes on, so print() cleans up after it. */
function isPrintable(code: number): boolean {
  return code >= 0x20 && code <= 0x7e || code >= 0xa0;
}

const enum PlainCsi {
  SGR,
  CURSOR_POSITION,
  CURSOR_MOVE,
  ERASE_CELLS
}

const NO_CELLS: Uint32Array = new Uint32Array(0);
const NO_WIDTHS: Uint8Array = new Uint8Array(0);
const DEC_SPECIAL_CHARSET = CHARSETS['0'];

/** Writes non-ASCII characters already known to be one cell wide, such as box drawing. */
function writeNarrowCells(cells: Uint32Array, x: number, cols: number, data: Uint32Array, start: number, end: number, widths: Uint8Array, fg: number, bg: number): number {
  const stop = Math.min(end, start + cols - x);
  let at = x * 3;
  let i = start;
  for (; i < stop; i++) {
    const code = data[i];
    if (code < 0xa0 || code > 0xffff || code === 0xad || widths[code] !== 1) {
      break;
    }
    cells[at] = code | 0x400000;
    cells[at + 1] = fg;
    cells[at + 2] = bg;
    at += 3;
  }
  return i > start ? i - start : 0;
}

/** Blanks the right half of a wide character that text ended on. */
function clearSplitCell(cells: Uint32Array, x: number, fg: number, bg: number): void {
  cells[x * 3] = 0x400000;
  cells[x * 3 + 1] = fg;
  cells[x * 3 + 2] = bg;
}

const $params = new Int32Array(32);

/** m H K A B C D G X */
const CSI_FINALS = [0x6d, 0x48, 0x4b, 0x41, 0x42, 0x43, 0x44, 0x47, 0x58];

/** Whether xterm's own handlers are the only ones for the sequences the ground run reads. */
function hasOnlyBuiltinHandlers(parser: EscapeSequenceParser): boolean {
  if (parser.hasBuiltinDispatch) {
    const csi = parser._csiHandlers;
    const clearedCsi = parser._clearedCsi;
    for (const final of CSI_FINALS) {
      if ((csi !== undefined && (csi.get(final)?.length ?? 0) > 0) || clearedCsi?.has(final)) {
        return false;
      }
    }
    const esc = parser._escHandlers;
    const clearedEsc = parser._clearedEsc;
    return !(esc !== undefined && ((esc.get(0x2830)?.length ?? 0) > 0 || (esc.get(0x2842)?.length ?? 0) > 0))
      && !clearedEsc?.has(0x2830) && !clearedEsc?.has(0x2842);
  }
  for (const final of CSI_FINALS) {
    if (parser._csiHandlers?.get(final)?.length !== 1) {
      return false;
    }
  }
  // ESC ( 0 and ESC ( B
  return parser._escHandlers?.get(0x2830)?.length === 1 && parser._escHandlers?.get(0x2842)?.length === 1;
}

const $charsetTables = new Map<ICharset, Uint16Array>();

/** What each ASCII character prints as in a replacement charset such as line drawing. */
function charsetTable(charset: ICharset | undefined): Uint16Array | null {
  if (!charset) {
    return null;
  }
  let table = $charsetTables.get(charset);
  if (!table) {
    table = new Uint16Array(0x7f);
    for (let code = 0; code < 0x7f; code++) {
      table[code] = (charset[String.fromCharCode(code)] || String.fromCharCode(code)).charCodeAt(0);
    }
    $charsetTables.set(charset, table);
  }
  return table;
}

/** Width per BMP codepoint, shared by every terminal; 255 until first use. */
const $widthsByVersion = new Map<string, Uint8Array>();

function widthsForVersion(version: string): Uint8Array {
  let widths = $widthsByVersion.get(version);
  if (!widths) {
    widths = new Uint8Array(0x10000).fill(255);
    $widthsByVersion.set(version, widths);
  }
  return widths;
}

/** Handles plain text and common sequences in one loop; xterm's own path makes several calls per character. */
export class GroundRun {
  private _widths: Uint8Array = NO_WIDTHS;
  private _widthsVersion = '';

  constructor(
    private readonly _handler: InputHandler,
    private readonly _parser: EscapeSequenceParser,
    private readonly _dirtyRows: IDirtyRowTracker,
    private readonly _bufferService: IBufferService,
    private readonly _charsetService: ICharsetService,
    private readonly _coreService: ICoreService,
    private readonly _optionsService: IOptionsService,
    private readonly _unicodeService: IUnicodeService
  ) {}

  /** Prints and applies what it can from `start`; returns the first index it did not consume. */
  public run(attr: AttributeData, data: Uint32Array, start: number, length: number): number {
    let fg = attr.fg | 0;
    let bg = attr.bg | 0;
    if (
      this._coreService.modes.insertMode
      || (bg & BgFlags.HAS_EXTENDED) !== 0
      || attr.extended.urlId !== 0
      || this._optionsService.rawOptions.screenReaderMode
    ) {
      return start;
    }
    const unicode = this._unicodeService;
    const version = unicode.activeVersion;
    if (version !== this._widthsVersion) {
      // For these a printable codepoint's width depends on what came before only after a zero-width joiner.
      if (version !== '6' && version !== '11' && version !== 'orca-11-zwj') {
        return start;
      }
      this._widths = NO_WIDTHS;
      this._widthsVersion = version;
    }
    let widths = this._widths;
    if (this._parser.precedingJoinState >> 3 !== 0) {
      return start;
    }
    const buffer = this._bufferService.buffer;
    let cols = this._bufferService.cols;
    const plainReset = attr.extended.ext === 0;
    const wraparound = this._coreService.decPrivateModes.wraparound;
    let x = buffer.x;
    let table = charsetTable(this._charsetService.charset);
    const parser = this._parser;
    let line: BufferLine | null = null;
    let cells: Uint32Array = NO_CELLS;
    let i = start;
    let segment = i;
    let join = 0;
    while (i < length) {
      let code = data[i];
      if (table !== null && code >= 0x20 && code < 0x7f) {
        code = table[code];
      }
      if (line === null && code >= 0x20) {
        // Loaded on the first write, so passing over a packed line leaves it packed.
        const target = buffer.lines.get(buffer.ybase + buffer.y) as BufferLine | undefined;
        if (!target || !isPrintable(code) || (x > 0 && target.getWidth(x - 1) === 2)) {
          break;
        }
        target._ensureUnpacked();
        cells = target._data;
        line = target;
      }
      if (table === null && code >= 0x20 && code < 0x7f) {
        const room = cols - x;
        if (room <= 0) {
          if (!wraparound) {
            break;
          }
          attr.fg = fg;
          attr.bg = bg;
          line = this._wrapGroundRun(line!, x, fg, bg);
          if (line === null) {
            this._parser.precedingJoinState = 0;
            return i;
          }
          cells = line._data;
          cols = this._bufferService.cols;
          x = 0;
          continue;
        }
        const written = writeAsciiCells(cells, x * 3, data, i, room < length - i ? i + room : length, fg, bg);
        x += written;
        i += written;
        continue;
      }
      if (code >= 0x20 && widths === NO_WIDTHS) {
        // 64 KB that a terminal showing only plain ASCII never needs.
        widths = this._widths = widthsForVersion(version);
      }
      const narrow = code < 0xa0 ? 0 : writeNarrowCells(cells, x, cols, data, i, length, widths, fg, bg);
      if (narrow > 0) {
        x += narrow;
        i += narrow;
        continue;
      }
      // print() drops soft hyphens.
      if ((code >= 0xa0 && code !== 0xad) || (code >= 0x20 && code < 0x7f)) {
        let width = code < 0x10000 ? widths[code] : unicode.wcwidth(code);
        if (width === 255) {
          width = unicode.wcwidth(code);
          widths[code] = width;
        }
        // print() keeps a pending underline color on Kitty image placeholders.
        if (width === 0 || (code === KITTY_PLACEHOLDER && !plainReset)) {
          break;
        }
        if (x + width > cols) {
          if (!wraparound) {
            break;
          }
          attr.fg = fg;
          attr.bg = bg;
          line = this._wrapGroundRun(line!, x, fg, bg);
          if (line === null) {
            this._parser.precedingJoinState = 0;
            return i;
          }
          cells = line._data;
          cols = this._bufferService.cols;
          x = 0;
        }
        const at = x * 3;
        cells[at] = code | (width << 22);
        cells[at + 1] = fg;
        cells[at + 2] = bg;
        if (width === 2) {
          cells[at + 3] = 0;
          cells[at + 4] = fg;
          cells[at + 5] = bg;
        }
        x += width;
        i++;
        continue;
      }
      if (code === 0x0a || code === 0x0d || (code === 0x09 && x < cols)) {
        if (i > segment) {
          line!._flags = (line!._flags & ~2) | 0;
          if (x < cols && cells[x * 3] === 0) {
            clearSplitCell(cells, x, fg, bg);
          }
        }
        // A CR immediately before LF only resets x. LF already dirties the starting row.
        if (code === 0x0d && i + 1 < length && data[i + 1] === 0x0a) {
          code = 0x0a;
          x = 0;
          i++;
        }
        buffer.x = x;
        if (code === 0x0a) {
          attr.fg = fg;
          attr.bg = bg;
          // lineFeed marks both rows and can synchronously trigger a resize.
          this._handler.lineFeed();
          if (this._bufferService.buffers.active !== buffer) {
            this._parser.precedingJoinState = 0;
            return i + 1;
          }
          cols = this._bufferService.cols;
        } else {
          this._dirtyRows.markDirty(buffer.y);
          buffer.x = code === 0x0d ? 0 : buffer.nextStop(x);
        }
        x = buffer.x;
        line = null;
        i++;
        segment = i;
        continue;
      }
      if (code !== 0x1b || !(parser.hasOnlyBuiltins ||= hasOnlyBuiltinHandlers(parser))) {
        break;
      }
      if (data[i + 1] === 0x28 && i + 2 < length && (data[i + 2] === 0x30 || data[i + 2] === 0x42)) {
        if (i > segment) {
          line!._flags = (line!._flags & ~2) | 0;
          if (x < cols && cells[x * 3] === 0) {
            clearSplitCell(cells, x, fg, bg);
          }
        }
        this._charsetService.setgCharset(0, data[i + 2] === 0x30 ? DEC_SPECIAL_CHARSET : DEFAULT_CHARSET);
        table = charsetTable(this._charsetService.charset);
        i += 3;
        segment = i;
        continue;
      }
      const next = this._readPlainCsi(data, i, length, fg, bg, plainReset);
      if (next === 0 || !buffer.lines.get(buffer.ybase + buffer.y)) {
        break;
      }
      if (i > segment) {
        line!._flags = (line!._flags & ~2) | 0;
        if (x < cols && cells[x * 3] === 0) {
          clearSplitCell(cells, x, fg, bg);
        }
      }
      i = next;
      segment = i;
      if (this._csi === PlainCsi.CURSOR_POSITION) {
        this._dirtyRows.markDirty(buffer.y);
        x = Math.min(cols - 1, this._cupX);
        buffer.x = x;
        buffer.y = Math.min(this._bufferService.rows - 1, this._cupY);
        this._dirtyRows.markDirty(buffer.y);
        line = null;
      } else if (this._csi === PlainCsi.CURSOR_MOVE) {
        this._dirtyRows.markDirty(buffer.y);
        x = this._movePlainCursor(x, cols);
        buffer.x = x;
        this._dirtyRows.markDirty(buffer.y);
        line = null;
      } else if (this._csi === PlainCsi.ERASE_CELLS) {
        this._dirtyRows.markDirty(buffer.y);
        attr.fg = fg;
        attr.bg = bg;
        x = this._erasePlainCells(x, cols);
        buffer.x = x;
        line = null;
      } else {
        fg = this._sgrFg;
        bg = this._sgrBg;
      }
    }
    if (i > segment) {
      line!._flags = (line!._flags & ~2) | 0;
      const last = table !== null && data[i - 1] < 0x7f ? table[data[i - 1]] : data[i - 1];
      join = unicode.charProperties(last, 0);
      if (x < cols && cells[x * 3] === 0 && !(i < length && isPrintable(data[i]))) {
        cells[x * 3] = 0x400000;
        cells[x * 3 + 1] = fg;
        cells[x * 3 + 2] = bg;
      }
    }
    if (i > start) {
      this._parser.precedingJoinState = join;
      attr.fg = fg;
      attr.bg = bg;
      if (line !== null) {
        buffer.x = x;
        this._dirtyRows.markDirty(buffer.y);
      }
    }
    return i;
  }

  /** Moves to the start of the next line as print() does at the right edge. */
  private _wrapGroundRun(line: BufferLine, x: number, fg: number, bg: number): BufferLine | null {
    const buffer = this._bufferService.buffer;
    const cols = this._bufferService.cols;
    for (let column = x; column < cols; column++) {
      line._data[column * 3] = 0x400000;
      line._data[column * 3 + 1] = fg;
      line._data[column * 3 + 2] = bg;
    }
    line._flags = (line._flags & ~2) | 0;
    this._dirtyRows.markDirty(buffer.y);
    buffer.x = 0;
    buffer.y++;
    if (buffer.y === buffer.scrollBottom + 1) {
      buffer.y--;
      this._bufferService.scroll(this._handler._eraseAttrData(), true);
      if (this._bufferService.buffers.active !== buffer) {
        return null;
      }
    } else {
      if (buffer.y >= this._bufferService.rows) {
        buffer.y = this._bufferService.rows - 1;
      }
      buffer.setWrapped(buffer.ybase + buffer.y, true);
    }
    const next = buffer.lines.get(buffer.ybase + buffer.y) as BufferLine | undefined;
    if (!next) {
      return null;
    }
    next._ensureUnpacked();
    return next;
  }

  /** Moves `buffer.y` and returns the new column for the CSI A, B, C, D or G last read. */
  private _movePlainCursor(x: number, cols: number): number {
    const buffer = this._bufferService.buffer;
    const count = this._csiCount;
    const column = x < cols ? x : cols - 1;
    switch (this._csiFinal) {
      case 0x41: {
        const room = buffer.y - buffer.scrollTop;
        buffer.y = Math.max(0, buffer.y - (room >= 0 && room < count ? room : count));
        return column;
      }
      case 0x42: {
        const room = buffer.scrollBottom - buffer.y;
        buffer.y = Math.min(this._bufferService.rows - 1, buffer.y + (room >= 0 && room < count ? room : count));
        return column;
      }
      case 0x43:
        return Math.min(cols - 1, column + count);
      case 0x44:
        return Math.max(0, column - count);
      default:
        return Math.min(cols - 1, count - 1);
    }
  }

  /** Runs the CSI K or X last read and returns the column it leaves the cursor in. */
  private _erasePlainCells(x: number, cols: number): number {
    const buffer = this._bufferService.buffer;
    const line = buffer.lines.get(buffer.ybase + buffer.y)!;
    const blank = buffer.getNullCell(this._handler._eraseAttrData());
    if (this._csiFinal === 0x58) {
      const column = x < cols ? x : cols - 1;
      line.replaceCells(column, column + this._csiCount, blank);
      return column;
    }
    if (this._csiCount === 1) {
      line.replaceCells(0, x + 1, blank);
      return x;
    }
    const start = this._csiCount === 2 ? 0 : x;
    line.replaceCells(start, cols, blank);
    if (start === 0) {
      buffer.setWrapped(buffer.ybase + buffer.y, false);
    }
    return x;
  }

  private _csi = PlainCsi.SGR;
  private _csiFinal = 0;
  private _csiCount = 0;
  private _sgrFg = 0;
  private _sgrBg = 0;
  private _cupX = 0;
  private _cupY = 0;

  /** Reads one common sequence into `_csi` and its fields; returns the index after it, or 0 to leave it to xterm. */
  private _readPlainCsi(data: Uint32Array, start: number, length: number, fg: number, bg: number, plainReset: boolean): number {
    if (start + 2 >= length || data[start + 1] !== 0x5b) {
      return 0;
    }
    const params = $params;
    let count = 0;
    let value = 0;
    let k = start + 2;
    for (; ; k++) {
      if (k >= length) return 0;
      const ch = data[k];
      if (ch >= 0x30 && ch <= 0x39) {
        value = value * 10 + ch - 0x30;
        if (value > 0xFFFF) return 0;
      } else if (ch === 0x3b || ch === 0x6d || (ch >= 0x41 && ch <= 0x44) || ch === 0x47 || ch === 0x48 || ch === 0x4b || ch === 0x58) {
        if (count === 32) return 0;
        params[count++] = value;
        value = 0;
        if (ch === 0x6d) break;
        if (ch === 0x48) {
          if (this._coreService.decPrivateModes.origin) return 0;
          this._cupX = count >= 2 ? (params[1] || 1) - 1 : 0;
          this._cupY = (params[0] || 1) - 1;
          this._csi = PlainCsi.CURSOR_POSITION;
          return k + 1;
        }
        if (ch !== 0x3b) {
          this._csiFinal = ch;
          if (ch === 0x4b) {
            if (params[0] > 2) return 0;
            this._csiCount = params[0];
            this._csi = PlainCsi.ERASE_CELLS;
            return k + 1;
          }
          if (this._coreService.decPrivateModes.origin) return 0;
          this._csiCount = params[0] || 1;
          this._csi = ch === 0x58 ? PlainCsi.ERASE_CELLS : PlainCsi.CURSOR_MOVE;
          return k + 1;
        }
      } else {
        return 0;
      }
    }
    const COLOR = 0x3FFFFFF;
    for (let i = 0; i < count; i++) {
      const p = params[i];
      if (p === 0) {
        if (!plainReset) return 0;
        fg = 0;
        bg = 0;
      } else if (p >= 30 && p <= 37) {
        fg = (fg & ~COLOR) | 0x1000000 | (p - 30);
      } else if (p >= 40 && p <= 47) {
        bg = (bg & ~COLOR) | 0x1000000 | (p - 40);
      } else if (p >= 90 && p <= 97) {
        fg = (fg & ~COLOR) | 0x1000008 | (p - 90);
      } else if (p >= 100 && p <= 107) {
        bg = (bg & ~COLOR) | 0x1000008 | (p - 100);
      } else if (p === 38 || p === 48) {
        let color = 0;
        if (i + 2 < count && params[i + 1] === 5) {
          color = 0x2000000 | (params[i + 2] & 0xFF);
          i += 2;
        } else if (i + 4 < count && params[i + 1] === 2) {
          color = 0x3000000 | (params[i + 2] & 0xFF) << 16 | (params[i + 3] & 0xFF) << 8 | (params[i + 4] & 0xFF);
          i += 4;
        } else {
          return 0;
        }
        if (p === 38) fg = (fg & ~COLOR) | color;
        else bg = (bg & ~COLOR) | color;
      } else if (p === 1) fg |= 0x8000000;
      else if (p === 2) bg |= 0x8000000;
      else if (p === 3) bg |= 0x4000000;
      else if (p === 5) fg |= FgFlags.BLINK;
      else if (p === 7) fg |= 0x4000000;
      else if (p === 8) fg |= FgFlags.INVISIBLE;
      else if (p === 9) fg |= FgFlags.STRIKETHROUGH;
      else if (p === 22) { fg &= ~0x8000000; bg &= ~0x8000000; }
      else if (p === 23) bg &= ~0x4000000;
      else if (p === 25) fg &= ~FgFlags.BLINK;
      else if (p === 27) fg &= ~0x4000000;
      else if (p === 28) fg &= ~FgFlags.INVISIBLE;
      else if (p === 29) fg &= ~FgFlags.STRIKETHROUGH;
      else if (p === 39) fg &= ~COLOR;
      else if (p === 49) bg &= ~COLOR;
      else return 0;
    }
    this._sgrFg = fg;
    this._sgrBg = bg;
    this._csi = PlainCsi.SGR;
    return k + 1;
  }
}

/** Attaches the fast path to a terminal; it costs nothing until setFastPath() turns it on. */
export function attachGroundRun(
  handler: InputHandler,
  bufferService: IBufferService,
  charsetService: ICharsetService,
  coreService: ICoreService,
  optionsService: IOptionsService,
  unicodeService: IUnicodeService
): void {
  const parser = handler._parser;
  if (!(parser instanceof EscapeSequenceParser)) {
    return;
  }
  let run: GroundRun | null = null;
  parser.groundRun = (data, start, length) => {
    run ??= new GroundRun(handler, parser, handler._dirtyRowTracker, bufferService, charsetService, coreService, optionsService, unicodeService);
    return run.run(handler._curAttrData as AttributeData, data, start, length);
  };
}
