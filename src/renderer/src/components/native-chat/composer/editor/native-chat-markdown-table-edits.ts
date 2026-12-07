import {
  renderTableRow,
  splitTableCells,
  trimSpace
} from '../../../../../../shared/native-chat/input/composer/native-chat-markdown-tables'
import {
  applyMarkdownTextEdit,
  type MarkdownTextChange
} from '../../../../../../shared/native-chat/input/composer/native-chat-markdown-line-edits'
import { markdownNodes } from './markdown/native-chat-composer-markdown-syntax'
import type { MarkdownFormatEdit } from './native-chat-markdown-format'

export type TableOperation =
  | 'insertRowAbove'
  | 'insertRowBelow'
  | 'insertColumnLeft'
  | 'insertColumnRight'
  | 'deleteRow'
  | 'deleteColumn'
  | 'deleteTable'

/** A row's list indent or quote markers, kept apart from its cells. */
type Row = { prefix: string; body: string }

type Table = { first: number; rows: Row[] }

/** `removed` lists, per row, what a column takes with it; `dropped` is a row that goes whole. */
type RowPlan = {
  rows: Row[]
  caretLine: number
  caretCell: number
  removed?: MarkdownTextChange[][]
  dropped?: number
}

// The delimiter row, under the header.
const SEPARATOR = 1
const CONTINUATION_PREFIX = /^[ \t>]*/
const NO_SELECTION = { start: 0, end: 0 }

/** The table holding line `caret`, as the parser bounds it. */
function tableAt(text: string, lines: readonly string[], caret: number): Table | null {
  for (const node of markdownNodes(text)) {
    const { start, end } = node.position!
    if (node.type !== 'table' || caret < start.line - 1 || caret > end.line - 1) {
      continue
    }
    const first = start.line - 1
    const rows = lines.slice(first, end.line).map((line, index) => {
      // Only the header can share its line with the marker of the list item holding it.
      const length = index === 0 ? start.column - 1 : CONTINUATION_PREFIX.exec(line)![0].length
      return { prefix: line.slice(0, length), body: line.slice(length) }
    })
    return { first, rows }
  }
  return null
}

/** Index of the cell the caret sits in, counted from the line's first cell. */
function cellIndexAt(line: string, offset: number): number {
  const before = line.slice(0, offset)
  let pipes = 0
  let backslashes = 0
  for (const char of before) {
    if (char === '|' && backslashes % 2 === 0) {
      pipes++
    }
    backslashes = char === '\\' ? backslashes + 1 : 0
  }
  return Math.max(0, pipes - (trimSpace(line).startsWith('|') ? 1 : 0))
}

function planRowInsert(table: Table, caret: number, above: boolean): RowPlan | null {
  const { rows } = table
  // The header and delimiter rows cannot have a row above them.
  if (above && caret <= SEPARATOR) {
    return null
  }
  // Below the delimiter row, a new row is the first body row.
  const at = above ? caret : Math.max(caret, SEPARATOR) + 1
  const columns = splitTableCells(rows[0].body).length
  const row = { prefix: rows[SEPARATOR].prefix, body: renderTableRow(Array(columns).fill('')) }
  return { rows: [...rows.slice(0, at), row, ...rows.slice(at)], caretLine: at, caretCell: 0 }
}

/** The caret does not stay on the delimiter row, which holds no text. */
function textLine(line: number): number {
  return line === SEPARATOR ? 0 : line
}

function planRowDelete(table: Table, caret: number, caretCell: number): RowPlan | null {
  if (caret <= SEPARATOR) {
    return null
  }
  const rows = table.rows.filter((_, index) => index !== caret)
  const caretLine = textLine(Math.min(caret, rows.length - 1))
  return { rows, caretLine, caretCell, dropped: caret }
}

function planColumnInsert(
  table: Table,
  caretLine: number,
  caretCell: number,
  side: 'left' | 'right'
): RowPlan {
  const columns = splitTableCells(table.rows[0].body).length
  const added = Math.min(side === 'left' ? caretCell : caretCell + 1, columns)
  const rows = table.rows.map(({ prefix, body }, index) => {
    const fill = index === SEPARATOR ? '---' : ''
    // A short row gets its omitted cells first, so the new one lands in the header's column.
    const cells = splitTableCells(body)
    const padded = [...cells, ...Array<string>(Math.max(0, added - cells.length)).fill(fill)]
    return {
      prefix,
      body: renderTableRow([...padded.slice(0, added), fill, ...padded.slice(added)])
    }
  })
  return { rows, caretLine: textLine(caretLine), caretCell: added }
}

function planColumnDelete(table: Table, caretLine: number, caretCell: number): RowPlan | null {
  const columns = splitTableCells(table.rows[0].body).length
  if (columns <= 1) {
    return null
  }
  const column = Math.min(caretCell, columns - 1)
  const removed = table.rows.map(({ body }) => cellRemoval(body, column))
  const rows = table.rows.map(({ prefix, body }, index) => ({
    prefix,
    body: applyMarkdownTextEdit(body, { changes: removed[index], selection: NO_SELECTION })
  }))
  const caretCellAfter = Math.min(column, columns - 2)
  return { rows, caretLine: textLine(caretLine), caretCell: caretCellAfter, removed }
}

/** Where typing goes in a cell: after its text, or after the first space of an empty one. */
function caretInCell(body: string, column: number): number {
  const ranges = cellRanges(body)
  const { from, to } = ranges[Math.min(column, ranges.length - 1)]
  if (from < to) {
    return to
  }
  const spaces = from - body.slice(0, from).replace(/[ \t]+$/, '').length
  return from - Math.max(0, spaces - 1)
}

/** Where each cell's text sits in a row, as `splitTableCells` splits it. */
function cellRanges(body: string): { from: number; to: number }[] {
  // An escaped character is consumed with its backslash, so `\|` splits nothing.
  const pipes = [...body.matchAll(/\\[\s\S]|\|/g)].filter((m) => m[0] === '|').map((m) => m.index)
  const first = trimSpace(body).startsWith('|') ? pipes.shift()! : -1
  const edges = [first, ...pipes, body.length]
  const ranges = edges.slice(1).map((end, index) => {
    const cell = body.slice(edges[index] + 1, end)
    const from = edges[index] + 1 + cell.length - cell.replace(/^[ \t]+/, '').length
    return { from, to: from + trimSpace(cell).length }
  })
  // A closing pipe leaves nothing after it, which is not a cell.
  const closed = ranges.length > 1 && trimSpace(body.slice(edges.at(-2)! + 1)) === ''
  return closed ? ranges.slice(0, -1) : ranges
}

/** The changes taking one column out of a row, without touching the text of the cells that stay. */
function cellRemoval(body: string, column: number): MarkdownTextChange[] {
  const ranges = cellRanges(body)
  // A row too short to reach the column keeps every cell it has.
  if (column >= ranges.length) {
    return []
  }
  const kept = ranges.filter((_, index) => index !== column)
  if (kept.length === 0) {
    return [{ from: 0, to: body.length, text: renderTableRow(['']) }]
  }
  const gaps = [
    { from: 0, to: kept[0].from, text: '| ' },
    ...kept.slice(1).map((cell, index) => ({ from: kept[index].to, to: cell.from, text: ' | ' })),
    { from: kept.at(-1)!.to, to: body.length, text: ' |' }
  ]
  return gaps.filter(({ from, to, text }) => body.slice(from, to) !== text)
}

function planFor(
  table: Table,
  caretLine: number,
  caretCell: number,
  operation: Exclude<TableOperation, 'deleteTable'>
): RowPlan | null {
  switch (operation) {
    case 'insertRowAbove':
      return planRowInsert(table, caretLine, true)
    case 'insertRowBelow':
      return planRowInsert(table, caretLine, false)
    case 'insertColumnLeft':
      return planColumnInsert(table, caretLine, caretCell, 'left')
    case 'insertColumnRight':
      return planColumnInsert(table, caretLine, caretCell, 'right')
    case 'deleteRow':
      return planRowDelete(table, caretLine, caretCell)
    case 'deleteColumn':
      return planColumnDelete(table, caretLine, caretCell)
  }
}

function lineOffset(lines: readonly string[], line: number): number {
  return lines.slice(0, line).reduce((sum, text) => sum + text.length + 1, 0)
}

/**
 * Edits the table around the caret, replacing the whole table. Returns null when the caret is not
 * in a table, or the operation has no effect there (a header or delimiter row cannot be deleted,
 * a table keeps one column). `caretOffset` is an offset into `text`.
 */
export function tableEdit(
  text: string,
  caretOffset: number,
  operation: TableOperation
): MarkdownFormatEdit | null {
  const lines = text.split('\n')
  const caretLine = text.slice(0, caretOffset).split('\n').length - 1
  const table = tableAt(text, lines, caretLine)
  if (table === null) {
    return null
  }
  const blockStart = lineOffset(lines, table.first)
  const tableLines = lines.slice(table.first, table.first + table.rows.length)
  const blockEnd = blockStart + tableLines.join('\n').length
  if (operation === 'deleteTable') {
    // A list marker before the header stays, on its own line; otherwise the newline goes too.
    const { prefix } = table.rows[0]
    const marker = /[^ \t>]/.test(prefix)
    const from = blockStart + (marker ? prefix.length : 0)
    const to = blockEnd + (!marker && text[blockEnd] === '\n' ? 1 : 0)
    return { from, to, insert: '', selectionStart: from, selectionEnd: from }
  }
  const local = caretLine - table.first
  const lineStart = text.lastIndexOf('\n', caretOffset - 1) + 1
  const { prefix, body } = table.rows[local]
  const caretCell = cellIndexAt(body, Math.max(0, caretOffset - lineStart - prefix.length))
  const plan = planFor(table, local, caretCell, operation)
  if (plan === null) {
    return null
  }
  const next = plan.rows.map((row) => row.prefix + row.body)
  const target = plan.rows[plan.caretLine]
  const caretAt =
    blockStart +
    lineOffset(next, plan.caretLine) +
    target.prefix.length +
    caretInCell(target.body, plan.caretCell)
  return {
    from: blockStart,
    to: blockEnd,
    insert: next.join('\n'),
    selectionStart: caretAt,
    selectionEnd: caretAt,
    changes: removalChanges(lines, table, plan)
  }
}

/** A deleted row or column as changes to the whole text; undefined for an operation that adds. */
function removalChanges(
  lines: readonly string[],
  table: Table,
  plan: RowPlan
): MarkdownTextChange[] | undefined {
  if (plan.dropped !== undefined) {
    // The row goes with the newline before it; the header above always has one to give.
    const from = lineOffset(lines, table.first + plan.dropped) - 1
    return [{ from, to: from + 1 + lines[table.first + plan.dropped].length, text: '' }]
  }
  return plan.removed?.flatMap((changes, index) => {
    const body = lineOffset(lines, table.first + index) + table.rows[index].prefix.length
    return changes.map(({ from, to, text }) => ({ from: body + from, to: body + to, text }))
  })
}
