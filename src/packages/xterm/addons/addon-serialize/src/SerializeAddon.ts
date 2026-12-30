/**
 * Copyright (c) 2019 The xterm.js authors. All rights reserved.
 * @license MIT
 *
 * (EXPERIMENTAL) This Addon is still under development
 */

import type { IBuffer, IBufferCell, IBufferLine, IBufferRange, ITerminalAddon, Terminal } from '@xterm/xterm';
import type { IHTMLSerializeOptions, SerializeAddon as ISerializeApi, ISerializeOptions, ISerializeRange } from '@xterm/addon-serialize';
import type { IColor } from 'common/Types';
import type { IAttributeData } from 'common/buffer/Types';
import { Attributes, UnderlineStyle } from 'common/buffer/Constants';

type BufferWrapHandler = ISerializeOptions['onNormalBufferWrap'];
type OscLinkData = { id?: string; uri: string };
type OscLinkedCell = { extended?: { urlId?: number; urlData?: OscLinkData } };
type TerminalWithCursorState = Terminal & {
  _core?: {
    buffer?: { savedCurAttrData?: IAttributeData; scrollTop: number; scrollBottom: number };
    buffers?: { normal?: { savedCurAttrData?: IAttributeData } };
    _inputHandler?: { _curAttrData?: IAttributeData & OscLinkedCell };
    _oscLinkService?: { getLinkData: (linkId: number) => OscLinkData | undefined };
    _themeService?: { colors: { ansi: Readonly<IColor[]> } };
  };
};

// Orca: lazy headless HTML fallback avoids importing browser/Types + common/Color and eager 256-color allocation.
let hexBytes: readonly string[] | undefined;
function getHexBytes(): readonly string[] {
  if (!hexBytes) {
    const out = new Array<string>(256);
    for (let i = 0; i < 256; i++) {
      out[i] = i < 16 ? '0' + i.toString(16) : i.toString(16);
    }
    hexBytes = out;
  }
  return hexBytes;
}

function formatRgbHex(color: number): string {
  const hex = getHexBytes();
  return '#' + hex[(color >>> 16) & 0xFF] + hex[(color >>> 8) & 0xFF] + hex[color & 0xFF];
}

let defaultAnsiColors: readonly IColor[] | undefined;
function getDefaultAnsiColors(): readonly IColor[] {
  if (!defaultAnsiColors) {
    const hex = getHexBytes();
    const baseHex = [
      '#2e3436', '#cc0000', '#4e9a06', '#c4a000', '#3465a4', '#75507b', '#06989a', '#d3d7cf',
      '#555753', '#ef2929', '#8ae234', '#fce94f', '#729fcf', '#ad7fa8', '#34e2e2', '#eeeeec'
    ];
    const colors = new Array<IColor>(256);
    for (let i = 0; i < 16; i++) {
      const h = baseHex[i];
      colors[i] = { css: h, rgba: ((parseInt(h.slice(1), 16) << 8) | 0xFF) >>> 0 };
    }
    const v = [0x00, 0x5f, 0x87, 0xaf, 0xd7, 0xff];
    for (let i = 0; i < 216; i++) {
      const r = v[(i / 36) % 6 | 0];
      const g = v[(i / 6) % 6 | 0];
      const b = v[i % 6];
      colors[16 + i] = {
        css: '#' + hex[r] + hex[g] + hex[b],
        rgba: ((r << 24) | (g << 16) | (b << 8) | 0xFF) >>> 0
      };
    }
    for (let i = 0; i < 24; i++) {
      const c = 8 + i * 10;
      const hx = hex[c];
      colors[232 + i] = {
        css: '#' + hx + hx + hx,
        rgba: ((c << 24) | (c << 16) | (c << 8) | 0xFF) >>> 0
      };
    }
    defaultAnsiColors = colors;
  }
  return defaultAnsiColors;
}

const GAP_OR_ERASE_RE = /\x1b\[\d+[CX]/;
// Blink toggles isolate standalone zero-width cells.
const JOINER_OR_BARRIER_RE = /\u200d|\x1b\[2?5m/;

function getOscLinkId(cell: IBufferCell | IAttributeData): number {
  return (cell as typeof cell & OscLinkedCell).extended?.urlId ?? 0;
}

function getOscLinkOpenSequence(terminal: Terminal, linkId: number, cell?: IBufferCell | IAttributeData): string {
  if (!linkId) {
    return '';
  }
  const data = (terminal as TerminalWithCursorState)._core?._oscLinkService?.getLinkData(linkId) ?? (cell as OscLinkedCell | undefined)?.extended?.urlData;
  if (!data) {
    return '';
  }
  const params = data.id === undefined ? '' : `id=${data.id}`;
  return `\u001b]8;${params};${data.uri}\u001b\\`;
}

function getActiveOscLinkSequence(terminal: Terminal): string {
  const attrs = (terminal as TerminalWithCursorState)._core?._inputHandler?._curAttrData;
  return attrs ? getOscLinkOpenSequence(terminal, getOscLinkId(attrs), attrs) : '';
}

// PATCH(orca): a wide glyph whose trailing half fell past the grid cannot be
// replayed in the last column (it would wrap and shift every row below), so it
// is serialized as a blank that keeps the row exactly the grid's width.
function isClippedWideCell(line: IBufferLine, col: number, cols: number, cell: IBufferCell): boolean {
  return col === cols - 1 && line.length > cols && cell.getWidth() > 1;
}

type RawBufferLine = IBufferLine & {
  getSameStyleText?: (start: number, limit: number) => string | undefined;
  getStoredLength?: () => number;
  getNoBgTrimmedLength?: () => number;
  getWidth?: (col: number) => number;
  hasContent?: (col: number) => number;
  getFg?: (col: number) => number;
};

const INVERSE_FG_FLAG = 0x4000000;

// PATCH(orca): start of the unpainted cells that end [startCol, endCol); most scrollback is these.
function findBlankTail(line: RawBufferLine, startCol: number, endCol: number): number {
  const stored = line.getStoredLength?.() ?? endCol;
  if (stored < endCol) {
    return Math.max(startCol, stored);
  }
  if (!line.getNoBgTrimmedLength || !line.getWidth || !line.getFg) {
    return endCol;
  }
  const trimmed = Math.max(startCol, line.getNoBgTrimmedLength());
  let tail = endCol;
  while (tail > trimmed && line.getWidth(tail - 1) === 1 && !(line.getFg(tail - 1) & INVERSE_FG_FLAG)) {
    tail--;
  }
  return tail;
}

// Width 1 with no codepoint (CellData.content layout). A width-0 stand-in would read as a
// wide glyph's trailer: skipped by _nextCell and treated as content by the wrap check.
const BLANK_CELL_CONTENT = 1 << 22;

function blankClippedWideCell(cell: IBufferCell): IBufferCell {
  (cell as IBufferCell & { content: number }).content = BLANK_CELL_CONTENT;
  return cell;
}

function constrain(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(value, high));
}

function escapeHTMLChar(c: string): string {
  switch (c) {
    case '&': return '&amp;';
    case '<': return '&lt;';
  }
  return c;
}

function equalFg(cell1: IBufferCell | IAttributeData, cell2: IBufferCell): boolean {
  return cell1.getFgColorMode() === cell2.getFgColorMode()
    && cell1.getFgColor() === cell2.getFgColor();
}

function equalBg(cell1: IBufferCell | IAttributeData, cell2: IBufferCell): boolean {
  return cell1.getBgColorMode() === cell2.getBgColorMode()
    && cell1.getBgColor() === cell2.getBgColor();
}

/** PATCH(orca): links draw an underline of their own, so their color counts even without an SGR one. */
function hasUnderlineColor(cell: IBufferCell | IAttributeData): boolean {
  return !!cell.isUnderline() && !cell.isUnderlineColorDefault();
}

function isDefaultPen(attrs: IAttributeData): boolean {
  return attrs.isAttributeDefault() && !attrs.extended.underlineColor;
}

function underlineColorSgr(color: number, rgb: boolean): string {
  return rgb
    ? '58:2::' + ((color >>> 16) & 0xFF) + ':' + ((color >>> 8) & 0xFF) + ':' + (color & 0xFF)
    : '58:5:' + (color & Attributes.PCOLOR_MASK);
}

function equalUnderline(cell1: IBufferCell | IAttributeData, cell2: IBufferCell): boolean {
  if (cell1.getUnderlineStyle() !== cell2.getUnderlineStyle()) {
    return false;
  }
  const hasColor = hasUnderlineColor(cell1);
  if (hasColor !== hasUnderlineColor(cell2)) {
    return false;
  }
  return !hasColor || (cell1.getUnderlineColor() === cell2.getUnderlineColor()
    && cell1.getUnderlineColorMode() === cell2.getUnderlineColorMode());
}

function equalFlags(cell1: IBufferCell | IAttributeData, cell2: IBufferCell): boolean {
  return cell1.isInverse() === cell2.isInverse()
    && cell1.isBold() === cell2.isBold()
    && equalUnderline(cell1, cell2)
    && cell1.isOverline() === cell2.isOverline()
    && cell1.isBlink() === cell2.isBlink()
    && cell1.isInvisible() === cell2.isInvisible()
    && cell1.isItalic() === cell2.isItalic()
    && cell1.isDim() === cell2.isDim()
    && cell1.isStrikethrough() === cell2.isStrikethrough();
}

function attributesEquals(cell1: IBufferCell | IAttributeData, cell2: IBufferCell): boolean {
  const cell1AsBufferCell = cell1 as IBufferCell;
  if (typeof cell1AsBufferCell.attributesEquals === 'function') {
    return cell1AsBufferCell.attributesEquals(cell2);
  }
  return equalFg(cell1, cell2)
    && equalBg(cell1, cell2)
    && equalFlags(cell1, cell2);
}

// Orca: xterm exposes DECSCA on its internal cells but omits it from visual attribute equality.
function isProtected(cell: IBufferCell | IAttributeData): boolean {
  return !!(cell as Partial<IAttributeData>).isProtected?.();
}

class StringSerializeHandler {
  private readonly _buffer: IBuffer;
  private readonly _terminal: Terminal;
  private readonly _savingLayout: boolean;
  private _rowIndex: number = 0;
  private _allRows: string[] = [];
  private _allRowSeparators: string[] = [];
  private readonly _sgrSeq: string[] = [];
  private _currentRow: string = '';
  private _nullCellCount: number = 0;

  // we can see a full colored cell and a null cell that only have background the same style
  // but the information isn't preserved by null cell itself
  // so wee need to record it when required.
  private _cursorStyle: IBufferCell;

  // where exact the cursor styles comes from
  // because we can't copy the cell directly
  // so we remember where the content comes from instead
  private _cursorStyleRow: number = 0;
  private _cursorStyleCol: number = 0;

  // this is a null cell for reference for checking whether background is empty or not
  private _backgroundCell: IBufferCell;
  private _defaultCell: IBufferCell;

  private _firstRow: number = 0;
  private _lastCursorRow: number = 0;
  private _lastCursorCol: number = 0;
  private _lastContentCursorRow: number = 0;
  private _lastContentCursorCol: number = 0;
  private _activeOscLinkId: number = 0;
  private _activeLinkStartRow = -1;
  private _afterJoiner = false;
  private _lastBackgroundCursorRow: number = -1;
  private _lastBackgroundCursorCol: number = 0;

  private _thisRowLastChar: IBufferCell;
  private _thisRowLastSecondChar: IBufferCell;
  private _nextRowFirstChar: IBufferCell;

  constructor(buffer: IBuffer, terminal: Terminal, savingLayout = false) {
    this._buffer = buffer;
    this._terminal = terminal;
    this._savingLayout = savingLayout;
    this._cursorStyle = buffer.getNullCell();
    this._backgroundCell = buffer.getNullCell();
    this._defaultCell = buffer.getNullCell();
    this._thisRowLastChar = buffer.getNullCell();
    this._thisRowLastSecondChar = buffer.getNullCell();
    this._nextRowFirstChar = buffer.getNullCell();
  }

  public serialize(range: IBufferRange, excludeFinalCursorPosition?: boolean, onBufferWrap?: BufferWrapHandler): string {
    return this.serializeRange(
      range.start.y,
      range.start.x,
      range.end.y,
      range.end.x,
      excludeFinalCursorPosition,
      onBufferWrap
    );
  }

  public serializeRange(
    startRow: number,
    startColumn: number,
    endRow: number,
    endColumn: number,
    excludeFinalCursorPosition?: boolean,
    onBufferWrap?: BufferWrapHandler
  ): string {
    if (endRow < startRow) {
      return '';
    }
    const cell1 = this._buffer.getNullCell();
    const cell2 = this._buffer.getNullCell();
    let oldCell = cell1;
    const cols = this._terminal.cols;

    const count = endRow - startRow + 1;
    this._rowIndex = 0;
    this._allRows = new Array<string>(count);
    this._allRowSeparators = new Array<string>(count);
    this._lastContentCursorRow = startRow;
    this._lastCursorRow = startRow;
    this._firstRow = startRow;
    this._cursorStyleRow = startRow;

    for (let row = startRow; row <= endRow; row++) {
      const line = this._buffer.getLine(row);
      if (line) {
        const startLineColumn = row === startRow ? startColumn : 0;
        // A line can be longer than cols, so stop at the edge of the grid
        const endLineColumn = row === endRow ? endColumn : Math.min(line.length, cols);
        const blankTail = findBlankTail(line, startLineColumn, endLineColumn);
        for (let col = startLineColumn; col < endLineColumn; col++) {
          // The first blank cell settles the background; the rest can only widen the pending move.
          if (col > blankTail) {
            this._nullCellCount += endLineColumn - col;
            break;
          }
          let c = line.getCell(col, oldCell === cell1 ? cell2 : cell1);
          if (!c) {
            console.warn(`Can't get cell at row=${row}, col=${col}`);
            continue;
          }
          if (isClippedWideCell(line, col, cols, c)) {
            c = blankClippedWideCell(c);
          }
          const extra = this._nextCell(c, oldCell, row, col, line, blankTail);
          if (extra) {
            col += extra;
          }
          oldCell = c;
        }
      }
      this._rowEnd(row, row === endRow);
    }

    return this._serializeString(Boolean(excludeFinalCursorPosition), onBufferWrap);
  }
  protected _rowEnd(row: number, isLastRow: boolean): void {
    // if there is colorful empty cell at line end, we must pad it back, or the color block
    // will missing
    if (this._nullCellCount > 0 && !equalBg(this._cursorStyle, this._backgroundCell)) {
      // use clear right to set background.
      this._currentRow += `\u001b[${this._nullCellCount}X`;
      this._afterJoiner = false;
      // PATCH(orca): the erase paints this row, so _serializeString must not trim it as trailing blank.
      this._lastBackgroundCursorRow = this._lastCursorRow;
      this._lastBackgroundCursorCol = this._lastCursorCol;
    }

    let rowSeparator = '';

    // handle row separator
    if (!isLastRow) {
      // Enable BCE. Orca: the break after the last row of the first screen already scrolls a row in.
      if (row - this._firstRow >= this._terminal.rows - 1) {
        this._buffer.getLine(this._cursorStyleRow)?.getCell(this._cursorStyleCol, this._backgroundCell);
      }

      // Fetch current line
      const currentLine = this._buffer.getLine(row)!;
      // A line can be longer than cols, so its last cell on screen is at cols - 1
      const currentLineLength = Math.min(currentLine.length, this._terminal.cols);
      // Fetch next line
      const nextLine = this._buffer.getLine(row + 1)!;

      if (!nextLine.isWrapped) {
        // just insert the line break
        rowSeparator = '\r\n';
        this._afterJoiner = false;
        // we sended the enter
        this._lastCursorRow = row + 1;
        this._lastCursorCol = 0;
      } else {
        rowSeparator = '';
        let thisRowLastChar = currentLine.getCell(currentLineLength - 1, this._thisRowLastChar)!;
        if (isClippedWideCell(currentLine, currentLineLength - 1, this._terminal.cols, thisRowLastChar)) {
          thisRowLastChar = blankClippedWideCell(thisRowLastChar);
        }
        const thisRowLastSecondChar = currentLine.getCell(currentLineLength - 2, this._thisRowLastSecondChar)!;
        const nextRowFirstChar = nextLine.getCell(0, this._nextRowFirstChar)!;
        const isNextRowFirstCharDoubleWidth = nextRowFirstChar.getWidth() > 1;

        // validate whether this line wrap is ever possible
        // which mean whether cursor can placed at a overflow position (x === row) naturally
        let isValid = false;

        if (
          // you must output character to cause overflow, control sequence can't do this
          nextRowFirstChar.getChars() &&
          (isNextRowFirstCharDoubleWidth ? this._nullCellCount <= 1 : this._nullCellCount <= 0)
        ) {
          if (
            // the last character can't be null,
            // you can't use control sequence to move cursor to (x === row)
            (thisRowLastChar.getChars() || thisRowLastChar.getWidth() === 0) &&
            // change background of the first wrapped cell also affects BCE
            // so we mark it as invalid to simplify the process to determine line separator
            equalBg(thisRowLastChar, nextRowFirstChar)
          ) {
            isValid = true;
          }

          if (
            // the second to last character can't be null if the next line starts with CJK,
            // you can't use control sequence to move cursor to (x === row)
            isNextRowFirstCharDoubleWidth &&
            (thisRowLastSecondChar.getChars() || thisRowLastSecondChar.getWidth() === 0) &&
            // change background of the first wrapped cell also affects BCE
            // so we mark it as invalid to simplify the process to determine line separator
            equalBg(thisRowLastChar, nextRowFirstChar) &&
            equalBg(thisRowLastSecondChar, nextRowFirstChar)
          ) {
            isValid = true;
          }
        }

        if (!isValid) {
          // force the wrap with magic
          // insert enough character to force the wrap
          // Orca: the first filler must advance even after a trailing joiner.
          if (this._afterJoiner) {
            rowSeparator = `\u001b[${this._cursorStyle.isBlink() ? 5 : 25}m`;
            this._afterJoiner = false;
          }
          rowSeparator += '-'.repeat(this._nullCellCount + 1);
          // move back and erase next line head
          rowSeparator += '\u001b[1D\u001b[1X';

          if (this._nullCellCount > 0) {
            // do these because we filled the last several null slot, which we shouldn't
            // a move of 0 means a move of 1, so skip the moves when the row has no content
            const contentLength = currentLineLength - this._nullCellCount;
            rowSeparator += '\u001b[A';
            if (contentLength > 0) {
              rowSeparator += `\u001b[${contentLength}C`;
            }
            rowSeparator += `\u001b[${this._nullCellCount}X`;
            if (contentLength > 0) {
              rowSeparator += `\u001b[${contentLength}D`;
            }
            rowSeparator += '\u001b[B';
          }

          // This is content and need the be serialized even it is invisible.
          // without this, wrap will be missing from outputs.
          this._lastContentCursorRow = row + 1;
          this._lastContentCursorCol = 0;

          // force commit the cursor position
          this._lastCursorRow = row + 1;
          this._lastCursorCol = 0;
        }
      }
    }

    this._allRows[this._rowIndex] = this._currentRow;
    this._allRowSeparators[this._rowIndex++] = rowSeparator;
    this._currentRow = '';
    this._nullCellCount = 0;
  }

  private _diffStyle(cell: IBufferCell | IAttributeData, oldCell: IBufferCell): string {
    if (cell.isAttributeDefault() && oldCell.isAttributeDefault()) {
      return '';
    }
    const protect = isProtected(cell);
    const protection = protect === isProtected(oldCell) ? '' : protect ? '\u001b[1"q' : '\u001b[0"q';
    if (attributesEquals(cell, oldCell)) {
      return protection;
    }
    // Orca: reuse one monomorphic string[] to avoid per-transition polymorphic arrays and deep string ropes.
    const sgrSeq = this._sgrSeq;
    sgrSeq.length = 0;
    const fgChanged = !equalFg(cell, oldCell);
    const bgChanged = !equalBg(cell, oldCell);
    const flagsChanged = !equalFlags(cell, oldCell);

    if (fgChanged || bgChanged || flagsChanged) {
      if (cell.isAttributeDefault()) {
        if (!oldCell.isAttributeDefault()) {
          sgrSeq.push('0');
        }
      } else {
        if (fgChanged) {
          const color = cell.getFgColor();
          if (cell.isFgRGB()) {
            sgrSeq.push('38;2;' + ((color >>> 16) & 0xFF) + ';' + ((color >>> 8) & 0xFF) + ';' + (color & 0xFF));
          } else if (cell.isFgPalette()) {
            sgrSeq.push(color >= 16 ? '38;5;' + color : '' + (color & 8 ? 90 + (color & 7) : 30 + (color & 7)));
          } else {
            sgrSeq.push('39');
          }
        }
        if (bgChanged) {
          const color = cell.getBgColor();
          if (cell.isBgRGB()) {
            sgrSeq.push('48;2;' + ((color >>> 16) & 0xFF) + ';' + ((color >>> 8) & 0xFF) + ';' + (color & 0xFF));
          } else if (cell.isBgPalette()) {
            sgrSeq.push(color >= 16 ? '48;5;' + color : '' + (color & 8 ? 100 + (color & 7) : 40 + (color & 7)));
          } else {
            sgrSeq.push('49');
          }
        }
        if (flagsChanged) {
          if (cell.isInverse() !== oldCell.isInverse()) { sgrSeq.push(cell.isInverse() ? '7' : '27'); }
          // PATCH(orca): bold (1) and dim (2) share the single reset param 22, so
          // they must be diffed as one intensity group with the clearing 22 emitted
          // BEFORE any re-set. Upstream's independent per-flag diff could emit
          // "1;22" (bold set, then wiped by dim's clear — \x1b[2mA\x1b[22m\x1b[1mB
          // loses B's bold on round-trip) or a bare "22" that drops a still-set
          // bold/dim, garbling Orca's hidden-terminal snapshot restores.
          const boldChanged = cell.isBold() !== oldCell.isBold();
          const dimChanged = cell.isDim() !== oldCell.isDim();
          if (boldChanged || dimChanged) {
            const clearsIntensity = (boldChanged && !cell.isBold()) || (dimChanged && !cell.isDim());
            if (clearsIntensity) { sgrSeq.push('22'); }
            if (cell.isBold() && (boldChanged || clearsIntensity)) { sgrSeq.push('1'); }
            if (cell.isDim() && (dimChanged || clearsIntensity)) { sgrSeq.push('2'); }
          }
          if (!equalUnderline(cell, oldCell)) {
            const style = cell.getUnderlineStyle();
            const hasColor = hasUnderlineColor(cell);
            if (style === UnderlineStyle.NONE) {
              if (oldCell.getUnderlineStyle() !== UnderlineStyle.NONE) { sgrSeq.push('24'); }
            } else if (style === UnderlineStyle.SINGLE && !hasColor) {
              sgrSeq.push('4');
            } else {
              // Use SGR 4:X format for underline styles
              sgrSeq.push('4:' + style);
            }
            // Handle underline color
            if (hasColor) {
              sgrSeq.push(underlineColorSgr(cell.getUnderlineColor(), cell.isUnderlineColorRGB()));
            } else if (hasUnderlineColor(oldCell)) {
              // PATCH(orca): neither 24 nor a new style clears the color, so it would tint a later underline.
              sgrSeq.push('59');
            }
          }
          if (cell.isOverline() !== oldCell.isOverline()) { sgrSeq.push(cell.isOverline() ? '53' : '55'); }
          if (cell.isBlink() !== oldCell.isBlink()) { sgrSeq.push(cell.isBlink() ? '5' : '25'); }
          if (cell.isInvisible() !== oldCell.isInvisible()) { sgrSeq.push(cell.isInvisible() ? '8' : '28'); }
          if (cell.isItalic() !== oldCell.isItalic()) { sgrSeq.push(cell.isItalic() ? '3' : '23'); }
          // PATCH(orca): dim handled in the intensity group above.
          if (cell.isStrikethrough() !== oldCell.isStrikethrough()) { sgrSeq.push(cell.isStrikethrough() ? '9' : '29'); }
        }
      }
    }

    if (sgrSeq.length === 0) {
      return protection;
    }
    const params = sgrSeq.length === 1 ? sgrSeq[0] : sgrSeq.join(';');
    return `\u001b[${params}m${protection}`;
  }

  private _setOscLink(linkId: number, cell?: IBufferCell, row = -1): string {
    if (linkId === this._activeOscLinkId) {
      return '';
    }
    let sequence = this._activeOscLinkId ? '\u001b]8;;\u001b\\' : '';
    this._activeOscLinkId = 0;
    const openSequence = getOscLinkOpenSequence(this._terminal, linkId, cell);
    if (openSequence) {
      this._activeOscLinkId = linkId;
      this._activeLinkStartRow = row;
      sequence += openSequence;
    }
    return sequence;
  }

  private _nextCell(cell: IBufferCell, oldCell: IBufferCell, row: number, col: number, line: RawBufferLine, limit: number): number | void {
    // a width 0 cell don't need to be count because it is just a placeholder after a CJK character;
    // PATCH(orca): unless it has text. A zero-width character right after an escape takes a column of its own.
    const width = cell.getWidth();
    const isZeroWidthText = width === 0 && cell.getCode() !== 0;

    if (width === 0 && !isZeroWidthText) {
      // Orca: a gap and erase can overwrite the new margin when a saved layout reopens narrower.
      if (this._savingLayout || (col > 0 && (line.getWidth?.(col - 1) ?? oldCell.getWidth()) > 1)) {
        return;
      }
      // Orca: inserting inside a wide glyph can leave its trailer without a leading cell.
      blankClippedWideCell(cell);
    }

    // this cell don't have content
    const first = cell.getChars();
    const run = width === 1 && first.length === 1 ? line.getSameStyleText?.(col, limit) : undefined;
    const chars = run ?? first;
    const isEmptyCell = chars === '';
    const nextLine = isEmptyCell && cell.isInverse() ? this._buffer.getLine(row + 1) : undefined;
    const nextRowFirstCell = nextLine?.getCell(0, this._nextRowFirstChar);
    // A pending wide glyph recreates its own final-column padding during replay.
    const isWideWrapPadding = col === this._terminal.cols - 1 &&
      nextLine?.isWrapped &&
      (nextRowFirstCell?.getWidth() ?? 0) > 1 &&
      !!nextRowFirstCell && attributesEquals(cell, nextRowFirstCell);
    // Cursor movement cannot reproduce an inverse cell's visible background.
    const materializeEmptyCell = isEmptyCell && !!cell.isInverse() && !isWideWrapPadding;

    // An unpainted blank with unchanged background only advances the pending cursor move.
    const skipBlank = isEmptyCell && !materializeEmptyCell;
    if (skipBlank && equalBg(this._cursorStyle, cell)) {
      this._nullCellCount += cell.getWidth();
      return;
    }
    const style = this._diffStyle(cell, this._cursorStyle);
    const styleChanged = skipBlank || style.length > 0;

    /**
     *  handles style change
     */
    if (styleChanged) {
      // before update the style, we need to fill empty cell back
      if (this._nullCellCount > 0) {
        // use clear right to set background.
        if (!equalBg(this._cursorStyle, this._backgroundCell)) {
          this._currentRow += `\u001b[${this._nullCellCount}X`;
        }
        // use move right to move cursor.
        this._currentRow += `\u001b[${this._nullCellCount}C`;
        this._nullCellCount = 0;
      }

      this._lastContentCursorRow = this._lastCursorRow = row;
      this._lastContentCursorCol = this._lastCursorCol = col;

      this._currentRow += style;
      this._afterJoiner = false;

      // update the last cursor style
      line.getCell(col, this._cursorStyle);
      this._cursorStyleRow = row;
      this._cursorStyleCol = col;
    }

    /**
     *  handles actual content
     */
    if (skipBlank) {
      this._nullCellCount += cell.getWidth();
    } else {
      if (this._nullCellCount > 0) {
        // we can just assume we have same style with previous one here
        // because style change is handled by previous stage
        // use move right when background is empty, use clear right when there is background.
        if (equalBg(this._cursorStyle, this._backgroundCell)) {
          this._currentRow += `\u001b[${this._nullCellCount}C`;
        } else {
          this._currentRow += `\u001b[${this._nullCellCount}X`;
          this._currentRow += `\u001b[${this._nullCellCount}C`;
        }
        this._nullCellCount = 0;
        this._afterJoiner = false;
      }

      // PATCH(orca): styling alone leaves restored OSC 8 links looking live but unclickable.
      const link = this._setOscLink(materializeEmptyCell ? 0 : getOscLinkId(cell), cell, row);
      this._currentRow += link;
      // Orca: reapplying blink separates adjacent cells without changing their style.
      if (isZeroWidthText || (this._afterJoiner && !link)) {
        this._currentRow += `\u001b[${cell.isBlink() ? 5 : 25}m`;
      }

      if (materializeEmptyCell) {
        const hasDecoration = !!cell.isUnderline() || !!cell.isStrikethrough() || !!cell.isOverline();
        if (hasDecoration) {
          this._currentRow += '\u001b[24;29;55m';
        }
        this._currentRow += ' '.repeat(cell.getWidth());
        if (hasDecoration) {
          this._currentRow += '\u001b[0m' + this._diffStyle(cell, this._defaultCell);
        }
      } else {
        this._currentRow += chars;
      }

      // Saved layouts can reopen at another width, where a forced break moves the cursor repaint.
      this._afterJoiner = first.length > 1 && first.charCodeAt(first.length - 1) === 0x200d && !this._savingLayout;

      // update cursor
      this._lastContentCursorRow = this._lastCursorRow = row;
      this._lastContentCursorCol = this._lastCursorCol = col + (run?.length ?? (width || 1));
      if (run) {
        return run.length - 1;
      }
      // Orca: skip a verified wide trailer without loading it into a second cell.
      if (width === 2 && line.getWidth?.(col + 1) === 0 && line.hasContent?.(col + 1) === 0) {
        return 1;
      }
    }
  }

  // Orca: the character whose printing left the cursor past the last column, if it can be printed again.
  private _loadPendingWrapCell(): IBufferCell | undefined {
    const cols = this._terminal.cols;
    if (this._buffer.cursorX < cols) {
      return undefined;
    }
    const line = this._buffer.getLine(this._buffer.baseY + this._buffer.cursorY);
    const last = line?.getCell(cols - 1);
    if (!line || !last || isClippedWideCell(line, cols - 1, cols, last)) {
      return undefined;
    }
    const cell = last.getWidth() === 0 && !last.getChars() ? line.getCell(cols - 2) : last;
    return cell?.getChars() && cell.getWidth() > 0 ? cell : undefined;
  }

  // Orca: reflow can move a repaint onto text damaged by a clamped erase or gap.
  private _canSkipWrapRepaint(row: number, rowEnd: number, edge: string): boolean {
    const first = row - this._firstRow;
    if (this._buffer.cursorX !== this._terminal.cols || first < 0 || first + 1 >= rowEnd) {
      return false;
    }
    let start = first;
    while (start > 0 && this._allRowSeparators[start - 1] === '') {
      start--;
    }
    if (this._buffer.getLine(this._firstRow + start)?.isWrapped !== false) {
      return false;
    }
    let pastCursorLine = false;
    let wrappedBelow = 0;
    for (let i = start; i < rowEnd; i++) {
      if (i + 1 < rowEnd && this._allRowSeparators[i] !== '\r\n' &&
          this._allRowSeparators[i] !== '') {
        return false;
      }
      if (i > first) {
        if (this._allRowSeparators[i - 1] === '') {
          wrappedBelow++;
        } else {
          pastCursorLine = true;
        }
      }
      // A clamped erase or gap can overwrite the margin. Keep a repaint that could restore the same glyph.
      if (GAP_OR_ERASE_RE.test(this._allRows[i])) {
        if (!pastCursorLine || this._allRowSeparators[i - 1] === '' || this._savedRowText(i).includes(edge)) {
          return false;
        }
      }
      if (JOINER_OR_BARRIER_RE.test(this._allRows[i])) {
        return false;
      }
    }
    // A wider replay can join rows below the cursor, moving the repaint up one line per join.
    for (let i = start - 1; i > 0 && wrappedBelow > 0; i--) {
      const separator = this._allRowSeparators[i - 1];
      if (separator === '\r\n') {
        wrappedBelow--;
      } else if (separator !== '' || GAP_OR_ERASE_RE.test(this._allRows[i]) || JOINER_OR_BARRIER_RE.test(this._allRows[i])) {
        return false;
      }
    }
    return true;
  }

  // After narrowing an alternate screen or ConPTY buffer, a row can still hold text outside the capture.
  private _savedRowText(index: number): string {
    const line = this._buffer.getLine(this._firstRow + index);
    if (!line) {
      return '';
    }
    let end = this._terminal.cols;
    if (line.length <= end) {
      return line.translateToString(true);
    }
    while (end > 0) {
      const cell = line.getCell(end - 1, this._thisRowLastChar);
      if (!cell || (!isClippedWideCell(line, end - 1, this._terminal.cols, cell) &&
          (cell.getChars() || cell.getWidth() === 0))) {
        break;
      }
      end--;
    }
    return line.translateToString(false, 0, end);
  }

  // terminal-tail-redraw-buffer treats a wrapped line as one row and drops everything below CUU.
  private _savedWrapCursor(row: number, rowEnd: number): [string, string] {
    let last = rowEnd - 1;
    let up = 0;
    let length = 0;
    while (last >= 0) {
      let blank = true;
      length = 0;
      do {
        const text = this._savedRowText(last);
        length += text.length;
        blank &&= !text.trim();
        last--;
      } while (last >= 0 && this._allRowSeparators[last] === '');
      if (!blank || this._firstRow + last < row) {
        break;
      }
      up++;
    }
    if (!up) {
      return ['', ''];
    }
    // Absolute UTF-16 column also works when the last blank line wrapped or contains wide spaces.
    const move = `\x1b[${up === 1 ? '' : up}A`;
    const column = `\x1b[${length + 1}G`;
    const remaining = this._terminal.cols - this._lastCursorCol;
    const margin = remaining > 0 ? `\x1b[${remaining}C` : '';
    return [move + column, move + margin];
  }

  protected _serializeString(excludeFinalCursorPosition: boolean, onBufferWrap?: BufferWrapHandler): string {
    let rowEnd = this._allRows.length;

    // the fixup is only required for data without scrollback
    // because it will always be placed at last line otherwise
    if (this._buffer.length - this._firstRow <= this._terminal.rows) {
      // PATCH(orca): keep trailing background-only rows, unless moving back from them would lose a pending wrap.
      if (
        this._lastBackgroundCursorRow > this._lastContentCursorRow &&
        (this._buffer.cursorX < this._terminal.cols || this._loadPendingWrapCell())
      ) {
        this._lastContentCursorRow = this._lastBackgroundCursorRow;
        this._lastContentCursorCol = this._lastBackgroundCursorCol;
      }
      rowEnd = Math.min(this._allRows.length, this._lastContentCursorRow + 1 - this._firstRow);
      this._lastCursorCol = this._lastContentCursorCol;
      this._lastCursorRow = this._lastContentCursorRow;
    }

    let content = '';

    for (let i = 0; i < rowEnd; i++) {
      content += this._allRows[i];
      if (i + 1 < rowEnd) {
        content += this._allRowSeparators[i];
      }
    }

    if (excludeFinalCursorPosition) {
      content += this._setOscLink(0);
    } else {
      const realCursorRow = this._buffer.baseY + this._buffer.cursorY;
      const realCursorCol = this._buffer.cursorX;

      const cursorMoved = (realCursorRow !== this._lastCursorRow || realCursorCol !== this._lastCursorCol);

      const wrapCell = cursorMoved ? this._loadPendingWrapCell() : undefined;
      // Orca: reopening an anonymous link splits off its last cell. Saved-layout fit probes need the original bytes.
      if (!wrapCell || onBufferWrap || this._activeLinkStartRow > realCursorRow ||
          getOscLinkId(wrapCell) !== this._activeOscLinkId) {
        content += this._setOscLink(0);
      }

      const moveRight = (offset: number): void => {
        if (offset > 0) {
          content += `\u001b[${offset}C`;
        } else if (offset < 0) {
          content += `\u001b[${-offset}D`;
        }
      };
      const moveDown = (offset: number): void => {
        if (offset > 0) {
          content += `\u001b[${offset}B`;
        } else if (offset < 0) {
          content += `\u001b[${-offset}A`;
        }
      };

      if (cursorMoved) {
        const start = content.length;
        moveDown(realCursorRow - this._lastCursorRow);
        if (wrapCell) {
          moveRight(realCursorCol - wrapCell.getWidth() - Math.min(this._lastCursorCol, this._terminal.cols - 1));
          // Orca: only printing in the last column leaves a wrap pending.
          const style = this._diffStyle(wrapCell, this._cursorStyle);
          content += style;
          content += this._setOscLink(getOscLinkId(wrapCell), wrapCell) + wrapCell.getChars() + this._setOscLink(0);
          if (onBufferWrap && this._canSkipWrapRepaint(realCursorRow, rowEnd, wrapCell.getChars())) {
            const [move, bounded] = this._savedWrapCursor(realCursorRow, rowEnd);
            onBufferWrap(start, content.length, move + style, bounded + style);
          }
          this._cursorStyle = wrapCell;
        } else {
          moveRight(realCursorCol - this._lastCursorCol);
        }
      }
    }

    // Restore the cursor's current style, see https://github.com/xtermjs/xterm.js/issues/3677
    // HACK: Internal API access since it's awkward to expose this in the API and serialize will
    // likely be the only consumer
    const curAttrData = (this._terminal as TerminalWithCursorState)._core!._inputHandler!._curAttrData!;
    return content + this.serializeStyle(curAttrData, this._cursorStyle);
  }

  public serializeStyle(attrs: IAttributeData, from: IBufferCell = this._defaultCell): string {
    // Orca: an open link masks the SGR underline with a dashed line until the link closes.
    if (getOscLinkId(attrs) && attrs.getUnderlineStyle() !== UnderlineStyle.NONE) {
      attrs = attrs.clone();
      attrs.extended.urlId = 0;
      attrs.updateExtended();
    }
    let style = this._diffStyle(attrs, from);
    // SGR 58 survives SGR 24 in the pen, even when the buffer has no extended attributes.
    const color = attrs.extended.underlineColor;
    if (color && !attrs.isUnderline()) {
      style += '\u001b[' + underlineColorSgr(color, (color & Attributes.CM_MASK) === Attributes.CM_RGB) + 'm';
    }
    return style;
  }
}

export class SerializeAddon implements ITerminalAddon, ISerializeApi {
  private _terminal: Terminal | undefined;

  public activate(terminal: Terminal): void {
    this._terminal = terminal;
  }

  // Orca: replay DECSC with the saved attributes, then return to the live pen.
  public serializeCursorSave(): string {
    if (!this._terminal) {
      throw new Error('Cannot use addon until it has been loaded');
    }
    const core = (this._terminal as TerminalWithCursorState)._core;
    const saved = core?.buffer?.savedCurAttrData;
    const live = core?._inputHandler?._curAttrData;
    if (!saved || !live || (isDefaultPen(saved) && isDefaultPen(live))) {
      return '\u001b7';
    }
    const handler = new StringSerializeHandler(this._terminal.buffer.active, this._terminal);
    const savedStyle = handler.serializeStyle(saved);
    const liveStyle = handler.serializeStyle(live);
    const save = savedStyle === liveStyle ? '\u001b7' : `\u001b[0m${savedStyle}\u001b7\u001b[0m${liveStyle}`;
    // DECRC only retains a link that was open at save time. Never reopen a closed link.
    if (getOscLinkId(live) && getOscLinkId(live) !== getOscLinkId(saved)) {
      return `\u001b]8;;\u001b\\${save}${getActiveOscLinkSequence(this._terminal)}`;
    }
    return save;
  }

  private _serializeBufferByScrollback(terminal: Terminal, buffer: IBuffer, scrollback?: number, onBufferWrap?: BufferWrapHandler): string {
    const maxRows = buffer.length;
    const correctRows = (scrollback === undefined) ? maxRows : constrain(scrollback + terminal.rows, 0, maxRows);
    const handler = new StringSerializeHandler(buffer, terminal, !!onBufferWrap);
    return handler.serializeRange(maxRows - correctRows, 0, maxRows - 1, terminal.cols, false, onBufferWrap);
  }

  private _serializeBufferByRange(terminal: Terminal, buffer: IBuffer, range: ISerializeRange, excludeFinalCursorPosition: boolean, onBufferWrap?: BufferWrapHandler): string {
    const handler = new StringSerializeHandler(buffer, terminal, !!onBufferWrap);
    return handler.serializeRange(
      typeof range.start === 'number' ? range.start : range.start.line,
      0,
      typeof range.end === 'number' ? range.end : range.end.line,
      terminal.cols,
      excludeFinalCursorPosition,
      onBufferWrap
    );
  }

  private _serializeBufferAsHTML(terminal: Terminal, options: Partial<IHTMLSerializeOptions>): string {
    const buffer = terminal.buffer.active;
    const handler = new HTMLSerializeHandler(buffer, terminal, options);
    const onlySelection = options.onlySelection ?? false;
    const range = options.range;
    if (range) {
      return handler.serialize({
        start: { x: range.startCol,             y: typeof range.startLine === 'number' ? range.startLine : range.startLine },
        end:   { x: terminal.cols, y: typeof range.endLine   === 'number' ? range.endLine   : range.endLine   }
      });
    }
    if (!onlySelection) {
      const maxRows = buffer.length;
      const scrollback = options.scrollback;
      const correctRows = (scrollback === undefined) ? maxRows : constrain(scrollback + terminal.rows, 0, maxRows);
      return handler.serialize({
        start: { x: 0,             y: maxRows - correctRows },
        end:   { x: terminal.cols, y: maxRows - 1           }
      });
    }

    const selection = this._terminal?.getSelectionPosition();
    if (selection !== undefined) {
      return handler.serialize({
        start: { x: selection.start.x, y: selection.start.y },
        end:   { x: selection.end.x,   y: selection.end.y   }
      });
    }

    return '';
  }

  /**
   * Serializes the scroll region (DECSTBM) if it's not set to the full terminal size.
   * Uses internal API access since scroll region is not exposed in the public API.
   */
  private _serializeScrollRegion(terminal: Terminal): string {
    // HACK: Internal API access since scroll region is not exposed in the public API
    const buffer = (terminal as TerminalWithCursorState)._core!.buffer!;
    const scrollTop: number = buffer.scrollTop;
    const scrollBottom: number = buffer.scrollBottom;

    // Only serialize if scroll region is not the default (full terminal size)
    if (scrollTop !== 0 || scrollBottom !== terminal.rows - 1) {
      // DECSTBM uses 1-based indices: CSI Ps ; Ps r
      return `\x1b[${scrollTop + 1};${scrollBottom + 1}r`;
    }

    return '';
  }

  private _serializeModes(terminal: Terminal): string {
    let content = '';
    const modes = terminal.modes;

    // Default: false
    if (modes.applicationCursorKeysMode) content += '\x1b[?1h';
    if (modes.applicationKeypadMode) content += '\x1b[?66h';
    if (modes.bracketedPasteMode) content += '\x1b[?2004h';
    if (modes.insertMode) content += '\x1b[4h';
    if (modes.originMode) content += '\x1b[?6h';
    if (modes.reverseWraparoundMode) content += '\x1b[?45h';
    if (modes.sendFocusMode) content += '\x1b[?1004h';
    // synchronizedOutputMode doesn't need to be serialized as it's a temporary mode

    // Default: true
    if (modes.wraparoundMode === false) content += '\x1b[?7l';

    // Default: 'none'
    if (modes.mouseTrackingMode !== 'none') {
      switch (modes.mouseTrackingMode) {
        case 'x10': content += '\x1b[?9h'; break;
        case 'vt200': content += '\x1b[?1000h'; break;
        case 'drag': content += '\x1b[?1002h'; break;
        case 'any': content += '\x1b[?1003h'; break;
      }
    }

    // Cursor visibility (DECTCEM)
    // Default: visible
    if (!modes.showCursor) {
      content += '\x1b[?25l';
    }

    return content;
  }

  public serialize(options?: ISerializeOptions): string {
    // TODO: Add combinedData support
    if (!this._terminal) {
      throw new Error('Cannot use addon until it has been loaded');
    }

    // Normal buffer
    let content = options?.range
      ? this._serializeBufferByRange(this._terminal, this._terminal.buffer.normal, options.range, true)
      : this._serializeBufferByScrollback(this._terminal, this._terminal.buffer.normal, options?.scrollback, options?.onNormalBufferWrap);

    // Alternate buffer
    if (!options?.excludeAltBuffer) {
      if (this._terminal.buffer.active.type === 'alternate') {
        // Orca: ?1049h saves the shell pen and fills alt with its background.
        const core = (this._terminal as TerminalWithCursorState)._core;
        const saved = core?.buffers?.normal?.savedCurAttrData;
        const live = core?._inputHandler?._curAttrData;
        const shellStyle = saved && !isDefaultPen(saved)
          ? new StringSerializeHandler(this._terminal.buffer.normal, this._terminal).serializeStyle(saved)
          : '';
        if (shellStyle || (live && !isDefaultPen(live))) {
          content += '\u001b[0m';
        }
        // DECSC lets split replays retain the shell pen across their own mode resets.
        if (shellStyle) content += shellStyle + '\u001b7';
        content += '\u001b[?1049h';
        if (shellStyle) content += '\u001b[0m\u001b[2J';
        content += '\u001b[H';
        const offset = content.length;
        const onWrap = !options?.range && options?.onAlternateBufferWrap;
        content += this._serializeBufferByScrollback(this._terminal, this._terminal.buffer.alternate, undefined,
          onWrap ? ((start, end, replacement, bounded) => onWrap(offset + start, offset + end, replacement, bounded)) : undefined);
      }
    }

    // Modes and scroll region
    if (!options?.excludeModes) {
      content += this._serializeModes(this._terminal);
      content += this._serializeScrollRegion(this._terminal);
    }

    // Restore the source terminal's live OSC pen only after all buffers are complete.
    content += getActiveOscLinkSequence(this._terminal);

    return content;
  }

  public serializeAsHTML(options?: Partial<IHTMLSerializeOptions>): string {
    if (!this._terminal) {
      throw new Error('Cannot use addon until it has been loaded');
    }

    return this._serializeBufferAsHTML(this._terminal, options ?? {});
  }

  public dispose(): void { }
}

export class HTMLSerializeHandler {
  private readonly _buffer: IBuffer;
  private readonly _terminal: Terminal;
  private _currentRow: string = '';

  private _htmlContent = '';

  private _ansiColors: Readonly<IColor[]>;
  private readonly _styleDefs: string[] = [];
  private readonly _decorations: string[] = [];

  constructor(
    buffer: IBuffer,
    terminal: Terminal,
    private readonly _options: Partial<IHTMLSerializeOptions>
  ) {
    this._buffer = buffer;
    this._terminal = terminal;

    // For xterm headless: fallback to ansi colors
    const themeService = (terminal as TerminalWithCursorState)._core?._themeService;
    this._ansiColors = themeService ? themeService.colors.ansi : getDefaultAnsiColors();
  }

  public serialize(range: IBufferRange): string {
    const cell1 = this._buffer.getNullCell();
    const cell2 = this._buffer.getNullCell();
    let oldCell = cell1;

    const startRow = range.start.y;
    const endRow = range.end.y;
    const startColumn = range.start.x;
    const endColumn = range.end.x;
    const cols = this._terminal.cols;

    this._beforeSerialize(endRow - startRow, startRow, endRow);

    for (let row = startRow; row <= endRow; row++) {
      const line = this._buffer.getLine(row);
      if (line) {
        const startLineColumn = row === startRow ? startColumn : 0;
        const endLineColumn = row === endRow ? endColumn : Math.min(line.length, cols);
        for (let col = startLineColumn; col < endLineColumn; col++) {
          let c = line.getCell(col, oldCell === cell1 ? cell2 : cell1);
          if (!c) {
            console.warn(`Can't get cell at row=${row}, col=${col}`);
            continue;
          }
          if (isClippedWideCell(line, col, cols, c)) {
            c = blankClippedWideCell(c);
          }
          this._nextCell(c, oldCell, row, col);
          oldCell = c;
        }
      }
      this._rowEnd(row, row === endRow);
    }

    this._afterSerialize();
    return this._serializeString();
  }

  protected _beforeSerialize(rows: number, start: number, end: number): void {
    this._htmlContent += '<html><body><!--StartFragment--><pre>';

    let foreground = '#000000';
    let background = '#ffffff';
    if (this._options.includeGlobalBackground ?? false) {
      foreground = this._terminal.options.theme?.foreground ?? '#ffffff';
      background = this._terminal.options.theme?.background ?? '#000000';
    }

    const globalStyleDefinitions = [];
    globalStyleDefinitions.push('color: ' + foreground + ';');
    globalStyleDefinitions.push('background-color: ' + background + ';');
    globalStyleDefinitions.push('font-family: ' + this._terminal.options.fontFamily + ';');
    globalStyleDefinitions.push('font-size: ' + this._terminal.options.fontSize + 'px;');
    this._htmlContent += '<div style=\'' + globalStyleDefinitions.join(' ') + '\'>';
  }

  protected _afterSerialize(): void {
    this._htmlContent += '</div>';
    this._htmlContent += '</pre><!--EndFragment--></body></html>';
  }

  protected _rowEnd(row: number, isLastRow: boolean): void {
    this._htmlContent += '<div><span>' + this._currentRow + '</span></div>';
    this._currentRow = '';
  }

  private _getHexColor(cell: IBufferCell, isFg: boolean): string | undefined {
    const color = isFg ? cell.getFgColor() : cell.getBgColor();
    if (isFg ? cell.isFgRGB() : cell.isBgRGB()) {
      return formatRgbHex(color);
    }
    if (isFg ? cell.isFgPalette() : cell.isBgPalette()) {
      return this._ansiColors[color].css;
    }
    return undefined;
  }

  private _getUnderlineColor(cell: IBufferCell): string | undefined {
    if (cell.isUnderlineColorDefault()) {
      return undefined;
    }
    const color = cell.getUnderlineColor();
    if (cell.isUnderlineColorRGB()) {
      return formatRgbHex(color);
    }
    // Palette color
    return this._ansiColors[color].css;
  }

  private _getUnderlineStyle(cell: IBufferCell): string {
    switch (cell.getUnderlineStyle()) {
      case UnderlineStyle.SINGLE:
        return 'underline';
      case UnderlineStyle.DOUBLE:
        return 'underline double';
      case UnderlineStyle.CURLY:
        return 'underline wavy';
      case UnderlineStyle.DOTTED:
        return 'underline dotted';
      case UnderlineStyle.DASHED:
        return 'underline dashed';
      default:
        return 'underline';
    }
  }

  private _diffStyle(cell: IBufferCell, oldCell: IBufferCell): string[] | undefined {
    if (attributesEquals(cell, oldCell)) {
      return undefined;
    }

    const content = this._styleDefs;
    content.length = 0;

    const fgChanged = !equalFg(cell, oldCell);
    const bgChanged = !equalBg(cell, oldCell);
    const flagsChanged = !equalFlags(cell, oldCell);

    if (fgChanged || bgChanged || flagsChanged) {
      const fgHexColor = this._getHexColor(cell, true);
      if (fgHexColor) {
        content.push('color: ' + fgHexColor + ';');
      }

      const bgHexColor = this._getHexColor(cell, false);
      if (bgHexColor) {
        content.push('background-color: ' + bgHexColor + ';');
      }

      if (cell.isInverse()) { content.push('color: #000000; background-color: #BFBFBF;'); }
      if (cell.isBold()) { content.push('font-weight: bold;'); }

      // Handle text-decoration (underline, overline, strikethrough, blink)
      const decorations = this._decorations;
      decorations.length = 0;
      if (cell.isUnderline()) {
        decorations.push(this._getUnderlineStyle(cell));
      }
      if (cell.isOverline()) {
        decorations.push('overline');
      }
      if (cell.isStrikethrough()) {
        decorations.push('line-through');
      }
      if (cell.isBlink()) {
        decorations.push('blink');
      }
      if (decorations.length > 0) {
        content.push('text-decoration: ' + decorations.join(' ') + ';');
      }

      // Handle underline color
      if (cell.isUnderline()) {
        const underlineColor = this._getUnderlineColor(cell);
        if (underlineColor) {
          content.push('text-decoration-color: ' + underlineColor + ';');
        }
      }

      if (cell.isInvisible()) { content.push('visibility: hidden;'); }
      if (cell.isItalic()) { content.push('font-style: italic;'); }
      if (cell.isDim()) { content.push('opacity: 0.5;'); }

      return content;
    }

    return undefined;
  }

  protected _nextCell(cell: IBufferCell, oldCell: IBufferCell, row: number, col: number): void {
    // a width 0 cell don't need to be count because it is just a placeholder after a CJK character;
    const isPlaceHolderCell = cell.getWidth() === 0;
    if (isPlaceHolderCell) {
      return;
    }

    // this cell don't have content
    const isEmptyCell = cell.getChars() === '';

    const styleDefinitions = this._diffStyle(cell, oldCell);

    // handles style change
    if (styleDefinitions) {
      this._currentRow += styleDefinitions.length === 0 ?
        '</span><span>' :
        '</span><span style=\'' + styleDefinitions.join(' ') + '\'>';
    }

    // handles actual content
    if (isEmptyCell) {
      this._currentRow += ' ';
    } else {
      this._currentRow += escapeHTMLChar(cell.getChars());
    }
  }

  protected _serializeString(): string {
    return this._htmlContent;
  }
}
