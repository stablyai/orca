import type {
  TerminalLinkBuffer,
  TerminalLinkBufferRange
} from '#shared/terminal/links/terminal-link-buffer'
import { extractLogicalLineFileLinkReadings } from '#shared/terminal/links/terminal-link-buffer-hit-testing'
import { rangeForParsedLinkOnRow } from '#shared/terminal/links/terminal-link-row-range'
import type { ParsedTerminalFileLink } from '#shared/terminal/links/terminal-links'
import {
  rangeForParsedFileLink,
  toWrappedLogicalLine,
  translateLineWithColumns,
  type WrappedLogicalLine
} from '#shared/terminal/links/wrapped-terminal-link-ranges'

// Why box-drawing only: an ASCII `|` is as likely a shell pipe as a table border.
const CELL_BORDER_PATTERN = /[│┃║]/g
const MAX_WRAPPED_PATH_ROWS = 5

type TableRow = {
  y: number
  sourceText: string
  columns: number[]
  isWrapped: boolean
  lineLength: number
  borderIndexes: number[]
  borderColumns: string
}

type CellRow = WrappedLogicalLine['rows'][number] & { continuesBelow: boolean }

type TableCellFileLink = {
  logicalLine: WrappedLogicalLine
  parsed: ParsedTerminalFileLink
  /** The path's cells on the requested row only: the next cell's text lies between its rows. */
  range: TerminalLinkBufferRange
}

function readTableRow(buffer: TerminalLinkBuffer, y: number): TableRow | null {
  const line = y >= 0 ? buffer.getLine(y) : undefined
  if (!line) {
    return null
  }
  const { text, columns } = translateLineWithColumns(line)
  const borderIndexes = Array.from(text.matchAll(CELL_BORDER_PATTERN), ({ index }) => index)
  if (borderIndexes.length < 2) {
    return null
  }
  return {
    y,
    sourceText: text,
    columns,
    isWrapped: line.isWrapped,
    lineLength: line.length,
    borderIndexes,
    borderColumns: borderIndexes.map((index) => columns[index]).join()
  }
}

function readCellRow(row: TableRow, cell: number): CellRow | null {
  const cellStart = row.borderIndexes[cell] + 1
  const cellEnd = row.borderIndexes[cell + 1]
  const cellText = row.sourceText.slice(cellStart, cellEnd)
  const text = cellText.trim()
  if (!text) {
    return null
  }
  const textStart = cellStart + cellText.indexOf(text)
  const columns = row.columns.slice(textStart, textStart + text.length + 1)
  return {
    y: row.y,
    sourceText: row.sourceText,
    isWrapped: row.isWrapped,
    lineLength: row.lineLength,
    text,
    columns,
    startIndex: 0,
    // Up to one column of padding: such text was cut mid-word, unless it is a folder listed above another entry.
    continuesBelow: columns[text.length] >= row.columns[cellEnd] - 1 && !/[\\/]$/.test(text)
  }
}

/** One reading per cell of the row: its text joined with the rows it was cut mid-word from. */
export function buildTableCellLogicalLines(
  buffer: TerminalLinkBuffer,
  bufferLineNumber: number
): WrappedLogicalLine[] {
  const currentY = bufferLineNumber - 1
  const current = readTableRow(buffer, currentY)
  if (!current) {
    return []
  }
  const rowsByY = new Map<number, TableRow | null>()
  const cellRowAt = (y: number, cell: number): CellRow | null => {
    let row = rowsByY.get(y)
    if (row === undefined) {
      row = readTableRow(buffer, y)
      rowsByY.set(y, row)
    }
    return row?.borderColumns === current.borderColumns ? readCellRow(row, cell) : null
  }

  return current.borderIndexes.slice(1).flatMap((_, cell) => {
    const hovered = readCellRow(current, cell)
    if (!hovered) {
      return []
    }
    const cellRows = [hovered]
    for (let y = currentY - 1; y > currentY - MAX_WRAPPED_PATH_ROWS; y--) {
      const above = cellRowAt(y, cell)
      if (!above?.continuesBelow) {
        break
      }
      cellRows.unshift(above)
    }
    let last = hovered
    for (let y = currentY + 1; last.continuesBelow && y < currentY + MAX_WRAPPED_PATH_ROWS; y++) {
      const below = cellRowAt(y, cell)
      if (!below) {
        break
      }
      cellRows.push(below)
      last = below
    }
    if (cellRows.length === 1) {
      return []
    }
    let text = ''
    const rows = cellRows.map((row) => {
      const startIndex = text.length
      text += row.text
      return { ...row, startIndex }
    })
    return [toWrappedLogicalLine(rows, text)]
  })
}

/** File paths wrapped inside a table cell; only a guess until the host finds the file. */
export function findTableCellFileLinksOnRow(
  buffer: TerminalLinkBuffer,
  bufferLineNumber: number,
  windowsHost: boolean
): TableCellFileLink[] {
  return buildTableCellLogicalLines(buffer, bufferLineNumber).flatMap((logicalLine) => {
    const { links, guesses } = extractLogicalLineFileLinkReadings(logicalLine, windowsHost)
    // Why URIs only: each spaced-path guess in a cell's prose would cost a host file check.
    const uriGuesses = guesses.filter(({ displayText }) => /^file:\//i.test(displayText))
    return [...links, ...uriGuesses].flatMap((parsed) => {
      const { startIndex, endIndex } = parsed
      const whole = rangeForParsedFileLink(logicalLine, startIndex, endIndex)
      const range = rangeForParsedLinkOnRow(logicalLine, startIndex, endIndex, bufferLineNumber)
      const wrappedRows = whole ? whole.end.y - whole.start.y + 1 : 0
      return range && wrappedRows > 1 && wrappedRows <= MAX_WRAPPED_PATH_ROWS
        ? [{ logicalLine, parsed, range }]
        : []
    })
  })
}
