import type {
  InlineMathRegion,
  MathRangeSlice,
  TerminalMathRange
} from './terminal-math-projection'
import type { ItalicAt, MathSource } from './terminal-math-source'

type Row = MathSource['rows'][number]
type RowSlice = MathRangeSlice & { offset: number; text: string }
type Continuation = { rows: RowSlice[]; region: InlineMathRegion; table: boolean }
const LEFT_CELL_CONTENT = /[^\s│┃┆┇┊┋]/
const MAX_CONTINUATION_ROWS = 16
const DISPLAY_BOUNDARY = /^(?:\$\$|\\(?:\[|\]|begin\{|end\{))/

function hasLeftContent(row: Row, railIndex: number): boolean {
  return LEFT_CELL_CONTENT.test(row.text.slice(0, Math.max(0, row.rails![railIndex].offset)))
}

function continuesCell(
  previous: Row,
  next: Row | undefined,
  railIndex: number,
  eligible: Set<number>
): next is Row {
  return Boolean(
    next?.rails &&
    !next.isWrapped &&
    eligible.has(next.offset) &&
    next.rails.length === previous.rails!.length &&
    next.rails.every(
      (rail, index) =>
        rail.column === previous.rails![index].column && rail.after === previous.rails![index].after
    ) &&
    !hasLeftContent(next, railIndex)
  )
}

function sliceRow(
  row: Row,
  rowIndex: number,
  after: number,
  end: number,
  offset: number
): RowSlice {
  const raw = row.text.slice(after, end)
  const trimmedStart = raw.trimStart()
  const from = after + raw.length - trimmedStart.length
  const text = trimmedStart.trimEnd()
  return { rowIndex, from, to: from + text.length, offset, text }
}

function sliceCell(row: Row, rowIndex: number, railIndex: number, offset: number): RowSlice {
  return sliceRow(
    row,
    rowIndex,
    Math.max(0, row.rails![railIndex].offset + 1),
    row.rails![railIndex + 1]?.offset ?? row.text.length,
    offset
  )
}

function indentedProseWraps(row: Row, next: Row | undefined, cols: number): next is Row {
  const indent = row.firstNonSpace
  if (
    indent < 1 ||
    indent > 3 ||
    next?.firstNonSpace !== indent ||
    row.isWrapped ||
    next.isWrapped ||
    row.leftRail ||
    next.leftRail ||
    row.rails ||
    next.rails
  ) {
    return false
  }
  const lastColumn = row.columns[row.textEnd]
  const following = next.text.slice(indent)
  if (
    lastColumn < cols / 2 ||
    DISPLAY_BOUNDARY.test(row.text.slice(indent)) ||
    DISPLAY_BOUNDARY.test(following)
  ) {
    return false
  }
  const token = /^\S+/.exec(following)?.[0]
  const width = token ? next.columns[indent + token.length] - next.columns[indent] : 0
  // A hard wrap preserves the indent and moves a word that cannot fit before the gutter.
  return lastColumn + 1 + width > cols - indent
}

export function hasMathContinuations(source: MathSource, cols: number): boolean {
  return source.rows.some(
    (row, i) => row.rails || indentedProseWraps(row, source.rows[i + 1], cols)
  )
}

function locateJoinedRange(
  source: MathSource,
  { rows, region, table }: Continuation,
  range: TerminalMathRange
): TerminalMathRange | undefined {
  const first = rows.findIndex(
    (cell) => range.start >= cell.offset && range.start < cell.offset + cell.text.length
  )
  const last = rows.findIndex(
    (cell) => range.end > cell.offset && range.end <= cell.offset + cell.text.length
  )
  if (range.displayMode || first === -1 || last <= first) {
    return
  }
  const slices = rows.slice(first, last + 1).map((cell) => ({
    rowIndex: cell.rowIndex,
    from: cell.from + Math.max(0, range.start - cell.offset),
    to: cell.from + Math.min(cell.text.length, range.end - cell.offset)
  }))
  const head = slices[0]
  const tail = slices.at(-1)!
  return {
    ...range,
    start: source.rows[head.rowIndex].offset + head.from,
    end: source.rows[tail.rowIndex].offset + tail.to,
    slices,
    ...(table ? { tableCell: region } : { proseBlock: region })
  }
}

function* findContinuations(
  source: MathSource,
  eligible: Set<number>,
  cols: number
): Generator<Continuation> {
  const { rows } = source
  for (let i = 0; i < rows.length - 1; i++) {
    const row = rows[i]
    const next = rows[i + 1]
    if (
      !eligible.has(row.offset) ||
      !eligible.has(next.offset) ||
      !indentedProseWraps(row, next, cols)
    ) {
      continue
    }
    const pieces: RowSlice[] = []
    let offset = 0
    let j = i
    for (; j < i + MAX_CONTINUATION_ROWS; j++) {
      const current = rows[j]
      const piece = sliceRow(current, j, 0, current.text.length, offset)
      pieces.push(piece)
      offset += piece.text.length + 1
      const following = rows[j + 1]
      if (
        !following ||
        !eligible.has(following.offset) ||
        !indentedProseWraps(current, following, cols)
      ) {
        break
      }
    }
    const end = pieces.at(-1)!.rowIndex
    yield {
      rows: pieces,
      table: false,
      region: { top: row.bufferRow, bottom: rows[end].bufferRow + 1, left: 0, right: cols }
    }
    i = end
  }
  yield* findTableContinuations(source, eligible, cols)
}

function* findTableContinuations(
  source: MathSource,
  eligible: Set<number>,
  cols: number
): Generator<Continuation> {
  for (let rowIndex = 0; rowIndex < source.rows.length - 1; rowIndex++) {
    const row = source.rows[rowIndex]
    if (!row.rails || row.isWrapped || !eligible.has(row.offset)) {
      continue
    }
    for (let railIndex = 0; railIndex < row.rails.length; railIndex++) {
      if (
        !hasLeftContent(row, railIndex) ||
        !continuesCell(row, source.rows[rowIndex + 1], railIndex, eligible)
      ) {
        continue
      }
      const cells = [sliceCell(row, rowIndex, railIndex, 0)]
      let offset = cells[0].text.length + 1
      for (let i = rowIndex + 1; i < rowIndex + MAX_CONTINUATION_ROWS; i++) {
        const continuation = source.rows[i]
        if (!continuesCell(row, continuation, railIndex, eligible)) {
          break
        }
        const cell = sliceCell(continuation, i, railIndex, offset)
        cells.push(cell)
        offset += cell.text.length + 1
      }
      const region = {
        top: row.bufferRow,
        bottom: source.rows[cells.at(-1)!.rowIndex].bufferRow + 1,
        left: row.rails[railIndex].after,
        right: row.rails[railIndex + 1]?.column ?? cols
      }
      yield { rows: cells, region, table: true }
    }
  }
}

export function joinTerminalMathContinuations(
  source: MathSource,
  ranges: TerminalMathRange[],
  eligible: Set<number>,
  cols: number,
  italicAt: ItalicAt,
  scan: (text: string, readItalic: ItalicAt) => Iterable<TerminalMathRange>
): TerminalMathRange[] {
  const joined: TerminalMathRange[] = []
  for (const continuation of findContinuations(source, eligible, cols)) {
    const { rows } = continuation
    const text = rows.map((cell) => cell.text).join(' ')
    for (const range of scan(text, (at) => {
      const row = rows.findLast((part) => part.offset <= at)
      if (row && at < row.offset + row.text.length) {
        return italicAt(source.rows[row.rowIndex].offset + row.from + at - row.offset)
      }
      return undefined
    })) {
      const located = locateJoinedRange(source, continuation, range)
      if (located) {
        joined.push(located)
      }
    }
  }
  if (!joined.length) {
    return ranges
  }
  const replaced = new Map<number, MathRangeSlice[]>()
  for (const range of joined) {
    for (const slice of range.slices!) {
      const parts = replaced.get(slice.rowIndex) ?? []
      parts.push(slice)
      replaced.set(slice.rowIndex, parts)
    }
  }
  return [
    ...ranges.filter((range) => {
      if (range.displayMode) {
        return true
      }
      const first = source.rowByOffset[range.start]
      const last = source.rowByOffset[range.end - 1]
      for (let i = first; i <= last; i++) {
        const row = source.rows[i]
        if (
          replaced
            .get(i)
            ?.some(
              (slice) => row.offset + slice.from < range.end && row.offset + slice.to > range.start
            )
        ) {
          return false
        }
      }
      return true
    }),
    ...joined
  ].sort((a, b) => a.start - b.start)
}
