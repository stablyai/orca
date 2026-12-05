import {
  renderTableRow,
  splitTableCells
} from '../../../../../../shared/native-chat/input/composer/native-chat-markdown-tables'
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

type RowPlan = { rows: Row[]; caretLine: number }

// The delimiter row, under the header.
const SEPARATOR = 1
const CONTINUATION_PREFIX = /^[ \t>]*/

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
  return Math.max(0, pipes - (line.trimStart().startsWith('|') ? 1 : 0))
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
  return { rows: [...rows.slice(0, at), row, ...rows.slice(at)], caretLine: at }
}

function planRowDelete(table: Table, caret: number): RowPlan | null {
  if (caret <= SEPARATOR) {
    return null
  }
  const rows = table.rows.filter((_, index) => index !== caret)
  return { rows, caretLine: Math.min(caret, rows.length - 1) }
}

function planColumnInsert(
  table: Table,
  caretLine: number,
  caretCell: number,
  side: 'left' | 'right'
): RowPlan {
  const rows = table.rows.map(({ prefix, body }, index) => {
    const cells = splitTableCells(body)
    const at = Math.min(side === 'left' ? caretCell : caretCell + 1, cells.length)
    const fill = index === SEPARATOR ? '---' : ''
    return { prefix, body: renderTableRow([...cells.slice(0, at), fill, ...cells.slice(at)]) }
  })
  return { rows, caretLine }
}

function planColumnDelete(table: Table, caretLine: number, caretCell: number): RowPlan | null {
  const columns = splitTableCells(table.rows[0].body).length
  if (columns <= 1) {
    return null
  }
  const column = Math.min(caretCell, columns - 1)
  // A row too short to reach the column keeps every cell it has.
  const rows = table.rows.map(({ prefix, body }) => ({
    prefix,
    body: renderTableRow(splitTableCells(body).filter((_, index) => index !== column))
  }))
  return { rows, caretLine }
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
      return planRowDelete(table, caretLine)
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
  const caretAt = blockStart + lineOffset(next, plan.caretLine) + next[plan.caretLine].length
  return {
    from: blockStart,
    to: blockEnd,
    insert: next.join('\n'),
    selectionStart: caretAt,
    selectionEnd: caretAt
  }
}
