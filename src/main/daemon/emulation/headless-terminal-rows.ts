import type { IBufferCell, IBufferLine, Terminal } from '@xterm/headless'
import {
  getClippedTerminalLineColumns,
  isWideGlyphWrapPadding,
  translateClippedTerminalLine,
  type TerminalGridReadOptions
} from '../../../shared/terminal/viewport/terminal-line-applied-columns'
import type { TerminalPaneColumns } from '#shared/terminal/input/terminal-composer-draft'
import type {
  RuntimeTerminalRowMetadata,
  TerminalStyleRun
} from '#shared/terminal/runtime/runtime-terminal-contracts'

export type HeadlessTerminalRow = { text: string; metadata: RuntimeTerminalRowMetadata }

function color(value: number, rgb: boolean, palette: boolean): string | number | null {
  if (rgb) {
    return `#${value.toString(16).padStart(6, '0')}`
  }
  return palette ? value : null
}

function styleRuns(line: IBufferLine, cols: number, cell: IBufferCell) {
  const runs: TerminalStyleRun[] = []
  for (let col = 0; col < cols; col++) {
    if (!line.getCell(col, cell) || cell.getWidth() === 0) {
      continue
    }
    const inverse = Boolean(cell.isInverse())
    const bold = Boolean(cell.isBold())
    const dim = Boolean(cell.isDim())
    const fg = color(cell.getFgColor(), cell.isFgRGB(), cell.isFgPalette())
    const bg = color(cell.getBgColor(), cell.isBgRGB(), cell.isBgPalette())
    if (!inverse && !bold && !dim && fg === null && bg === null) {
      continue
    }
    const last = runs.at(-1)
    const end = Math.min(cols, col + cell.getWidth())
    if (
      last &&
      last.end === col &&
      last.inverse === inverse &&
      last.bold === bold &&
      last.dim === dim &&
      last.fg === fg &&
      last.bg === bg
    ) {
      last.end = end
    } else {
      runs.push({ start: col, end, inverse, bold, dim, fg, bg })
    }
  }
  return runs
}

export function annotateScreenRows(
  terminal: Terminal,
  rows: HeadlessTerminalRow[],
  promptRow?: number
) {
  const buffer = terminal.buffer.active
  const cell = buffer.getNullCell()
  for (const [screenRow, { text, metadata }] of rows.entries()) {
    const line = buffer.getLine(buffer.viewportY + screenRow)
    metadata.screenRow = screenRow
    metadata.styles =
      line && text && screenRow !== promptRow ? styleRuns(line, terminal.cols, cell) : []
  }
  const row = buffer.baseY + buffer.cursorY - buffer.viewportY
  return {
    row,
    col: Math.min(buffer.cursorX, terminal.cols - 1),
    visible: terminal.modes.showCursor && row >= 0 && row < terminal.rows
  }
}

function terminalRowRange(terminal: Terminal, limit?: number) {
  const buffer = terminal.buffer.active
  return {
    buffer,
    start:
      limit === undefined
        ? buffer.viewportY
        : Math.max(0, buffer.length - Math.max(0, Math.floor(limit))),
    end: limit === undefined ? buffer.viewportY + terminal.rows : buffer.length
  }
}

export function readHeadlessTerminalVisibleRange(terminal: Terminal) {
  const buffer = terminal.buffer.active
  const start = buffer.viewportY
  return {
    start,
    endExclusive: Math.min(buffer.length, start + terminal.rows),
    totalLength: buffer.length
  }
}

export function readHeadlessTerminalLines(terminal: Terminal, limit?: number): string[] {
  const { buffer, start, end } = terminalRowRange(terminal, limit)
  const lines: string[] = []
  for (let row = start; row < end; row += 1) {
    lines.push(buffer.getLine(row)?.translateToString(true) ?? '')
  }
  return lines
}

/** A viewport row that shows only `text` in one pane's columns and is as painted in the others. */
export function readHeadlessTerminalRowBesidePane(
  terminal: Terminal,
  row: number,
  { start, end }: TerminalPaneColumns,
  text: string
): string {
  const buffer = terminal.buffer.active
  const line = buffer.getLine(buffer.viewportY + row)
  const left = line?.translateToString(false, 0, start) ?? ''
  const right = line?.translateToString(false, end, terminal.cols) ?? ''
  return `${left}${text.padEnd(end - start)}${right}`.trimEnd()
}

/** Reads the viewport up from its bottom row, stopping once `maxNonBlank` rows hold text or after `maxRows` rows. */
export function readHeadlessTerminalBottomLines(
  terminal: Terminal,
  maxNonBlank: number,
  maxRows: number
): string[] {
  const { buffer, start, end } = terminalRowRange(terminal)
  const translateGridLine = createGridLineTranslator(terminal)
  const lowest = Math.max(start, end - maxRows)
  const lines: string[] = []
  let nonBlank = 0
  for (let row = end - 1; row >= lowest && nonBlank < maxNonBlank; row -= 1) {
    const text = translateGridLine(buffer.getLine(row), true)
    nonBlank += text.trim().length > 0 ? 1 : 0
    lines.push(text)
  }
  return lines.toReversed()
}

export function readHeadlessTerminalRows(
  terminal: Terminal,
  limit?: number,
  options?: TerminalGridReadOptions
): HeadlessTerminalRow[] {
  if (options?.clipToGrid && limit === undefined) {
    return readHeadlessTerminalGridRows(terminal)
  }
  const { buffer, start, end } = terminalRowRange(terminal, limit)
  const rows: HeadlessTerminalRow[] = []
  for (let row = start; row < end; row += 1) {
    const line = buffer.getLine(row)
    const nextLine = buffer.getLine(row + 1)
    const text = line?.translateToString(true) ?? ''
    rows.push({
      text,
      metadata: {
        wrapped: line?.isWrapped ?? false,
        trailingSpaces:
          line && nextLine?.isWrapped
            ? line.translateToString(false).length -
              text.length -
              Number(isWideGlyphWrapPadding(line, nextLine, line.length))
            : 0
      }
    })
  }
  return rows
}

/** After a shrink, cells past `cols` stay in a line until a repaint clears them, so cut rows at the grid edge. */
function createGridLineTranslator(terminal: Terminal) {
  let reusableCell: IBufferCell | undefined
  return (line: IBufferLine | undefined, trimRight: boolean): string => {
    if (!line || line.length <= terminal.cols) {
      return line?.translateToString(trimRight) ?? ''
    }
    reusableCell ??= terminal.buffer.active.getNullCell()
    const clipped = getClippedTerminalLineColumns(line, terminal.cols, reusableCell)
    return clipped
      ? translateClippedTerminalLine(line, clipped, trimRight, reusableCell)
      : line.translateToString(trimRight)
  }
}

function readHeadlessTerminalGridRows(terminal: Terminal): HeadlessTerminalRow[] {
  const { buffer, start, end } = terminalRowRange(terminal)
  const translateGridLine = createGridLineTranslator(terminal)
  const rows: HeadlessTerminalRow[] = []
  for (let row = start; row < end; row += 1) {
    const line = buffer.getLine(row)
    const nextLine = buffer.getLine(row + 1)
    const text = translateGridLine(line, true)
    rows.push({
      text,
      metadata: {
        wrapped: line?.isWrapped ?? false,
        trailingSpaces:
          line && nextLine?.isWrapped
            ? translateGridLine(line, false).length -
              text.length -
              // A row wider than the grid had its wrap padding cell clipped away already.
              Number(
                line.length <= terminal.cols && isWideGlyphWrapPadding(line, nextLine, line.length)
              )
            : 0
      }
    })
  }
  return rows
}

/** Ctrl+L is safe at an empty PSReadLine prompt; PowerShell’s continuation prompt (>>) is excluded. */
export function isHeadlessCursorOnEmptyPromptLine(terminal: Terminal): boolean {
  const buffer = terminal.buffer.active
  const line = buffer.getLine(buffer.baseY + buffer.cursorY)
  if (!line) {
    return false
  }
  const upToCursor = line.translateToString(true, 0, buffer.cursorX).trimEnd()
  const fullLine = line.translateToString(true).trimEnd()
  return fullLine === upToCursor && upToCursor.endsWith('>') && !upToCursor.endsWith('>>')
}
