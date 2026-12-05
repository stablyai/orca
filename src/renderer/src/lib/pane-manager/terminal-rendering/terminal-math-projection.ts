import type { MathSource } from './terminal-math-source'

export type TerminalMathSpan = {
  bufferRow: number
  startCol: number
  endCol: number
  contentStartCol: number
  contentEndCol: number
  hasTrailingText: boolean
  isWrapped: boolean
  frame?: 'box' | 'right-rail'
}

type MathRows = { top: number; bottom: number }
export type InlineMathRegion = MathRows & { left: number; right: number }

export type TerminalMathMatch = {
  tex: string
  displayMode: boolean
  spans: TerminalMathSpan[]
  borrowedRows?: MathRows
  tableCell?: InlineMathRegion
  proseBlock?: InlineMathRegion
}

export type MathRangeSlice = { rowIndex: number; from: number; to: number }

export type TerminalMathRange = {
  start: number
  end: number
  tex: string
  displayMode: boolean
  slices?: MathRangeSlice[]
  tableCell?: InlineMathRegion
  proseBlock?: InlineMathRegion
}

export type TerminalMathViewport = {
  viewportY: number
  rows: number
  cols: number
  cursorBufferRow: number | null
  cursorCol?: number
}

type MathSourceRow = MathSource['rows'][number]

function borrowDisplayRows(
  rows: MathSourceRow[],
  index: number,
  occupied: Set<number>,
  cursorBufferRow: number | null
): MathRows | undefined {
  const formulaRow = rows[index]
  let top = formulaRow.bufferRow
  let bottom = top + 1
  for (const side of [-1, 1]) {
    const neighbor = rows[index + side]
    if (
      !neighbor ||
      neighbor.isWrapped ||
      neighbor.textEnd !== 0 ||
      neighbor.bufferRow === cursorBufferRow ||
      occupied.has(neighbor.bufferRow) ||
      neighbor.leftRail !== formulaRow.leftRail ||
      neighbor.rightRail !== formulaRow.rightRail ||
      neighbor.contentStartCol !== formulaRow.contentStartCol ||
      neighbor.contentEndCol !== formulaRow.contentEndCol
    ) {
      continue
    }
    occupied.add(neighbor.bufferRow)
    top = Math.min(top, neighbor.bufferRow)
    bottom = Math.max(bottom, neighbor.bufferRow + 1)
  }
  return bottom - top > 1 ? { top, bottom } : undefined
}

export function projectTerminalMath(
  source: MathSource,
  ranges: Iterable<TerminalMathRange>,
  viewport: TerminalMathViewport
): TerminalMathMatch[] {
  const { viewportY, rows, cols, cursorBufferRow, cursorCol } = viewport
  const viewportEnd = viewportY + rows
  const occupied = new Set<number>()
  const located = Array.from(ranges, (range) => {
    const first = source.rowByOffset[range.start]
    const last = source.rowByOffset[range.end - 1]
    for (let i = first; i <= last; i++) {
      occupied.add(source.rows[i].bufferRow)
    }
    return { ...range, first, last }
  })
  const matches: TerminalMathMatch[] = []
  for (const {
    start,
    end,
    tex,
    displayMode,
    slices,
    tableCell,
    proseBlock,
    first,
    last
  } of located) {
    const startRow = source.rows[first].bufferRow
    const endRow = source.rows[last].bufferRow
    if (cursorBufferRow !== null && startRow <= cursorBufferRow && endRow >= cursorBufferRow) {
      const cursorIndex = first + cursorBufferRow - startRow
      const row = source.rows[cursorIndex]
      const slice = slices?.[cursorIndex - first]
      const from = slice?.from ?? Math.max(0, start - row.offset)
      const to = slice?.to ?? Math.min(row.text.length, end - row.offset)
      if (
        cursorCol === undefined ||
        row.leftRail === '>' ||
        /^ *[>❯] /.test(row.text) ||
        (cursorCol >= row.columns[from] && cursorCol <= row.columns[to] + 1)
      ) {
        continue
      }
    }
    let borrowedRows: MathRows | undefined
    const row = source.rows[first]
    if (
      displayMode &&
      first === last &&
      !row.isWrapped &&
      row.firstNonSpace === start - row.offset &&
      row.textEnd === end - row.offset
    ) {
      borrowedRows = borrowDisplayRows(source.rows, first, occupied, cursorBufferRow)
    }
    if (
      (borrowedRows?.top ?? startRow) >= viewportEnd ||
      (borrowedRows?.bottom ?? endRow + 1) <= viewportY
    ) {
      continue
    }
    const spans: TerminalMathSpan[] = []
    let touchesTable = false
    for (let i = first; i <= last; i++) {
      const row = source.rows[i]
      const slice = slices?.[i - first]
      const from = slice?.from ?? Math.max(0, start - row.offset)
      const to = slice?.to ?? Math.min(row.text.length, end - row.offset)
      const startCol = row.columns[from]
      const endCol = row.columns[to]
      const hasLeadingText = row.firstNonSpace >= 0 && row.firstNonSpace < from
      let trailingStart = to
      while (trailingStart < row.textEnd && /\s/.test(row.text[trailingStart])) {
        trailingStart++
      }
      const hasTrailingText = trailingStart < row.textEnd
      const frame = row.leftRail && !hasLeadingText && !hasTrailingText ? 'box' : 'right-rail'
      touchesTable ||= row.rails !== undefined
      spans.push({
        bufferRow: row.bufferRow,
        startCol,
        endCol,
        contentStartCol: hasLeadingText ? startCol : row.contentStartCol,
        contentEndCol: hasTrailingText ? row.columns[trailingStart] : row.contentEndCol,
        hasTrailingText,
        isWrapped: row.isWrapped,
        frame: row.rightRail ? frame : undefined
      })
    }
    const cell =
      tableCell ?? (!displayMode && first === last ? cellBounds(row, spans[0], cols) : undefined)
    if (!displayMode && touchesTable && !cell) {
      continue
    }
    matches.push({
      tex,
      displayMode,
      spans,
      borrowedRows,
      ...(cell ? { tableCell: cell } : {}),
      ...(proseBlock ? { proseBlock } : {})
    })
  }
  return matches
}

function cellBounds(
  row: MathSourceRow,
  span: TerminalMathSpan,
  cols: number
): InlineMathRegion | undefined {
  if (!row.rails) {
    return
  }
  let left = 0
  let right = cols
  for (const rail of row.rails) {
    if (rail.after <= span.startCol) {
      left = rail.after
    } else if (rail.column >= span.endCol) {
      right = rail.column
      break
    } else {
      return
    }
  }
  return { top: span.bufferRow, bottom: span.bufferRow + 1, left, right }
}
