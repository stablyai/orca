import type { MarkdownFormatEdit } from './native-chat-markdown-format'

export type TableOperation =
  | 'insertRowAbove'
  | 'insertRowBelow'
  | 'insertColumnLeft'
  | 'insertColumnRight'
  | 'deleteRow'
  | 'deleteColumn'
  | 'deleteTable'

type Table = { first: number; separator: number; last: number }

type RowPlan = { lines: string[]; caretLine: number }

const SEPARATOR_CELL = /^:?-+:?$/

function endsWithUnescapedPipe(inner: string): boolean {
  const trailing = /(\\*)\|$/.exec(inner)
  return trailing !== null && trailing[1].length % 2 === 0
}

/** Cell texts of a row, without the outer pipes; an escaped pipe stays inside its cell. */
function splitCells(line: string): string[] {
  const trimmed = line.trim()
  const inner = trimmed.startsWith('|') ? trimmed.slice(1) : trimmed
  const body = endsWithUnescapedPipe(inner) ? inner.slice(0, -1) : inner
  const cells: string[] = []
  let current = ''
  let backslashes = 0
  for (const char of body) {
    if (char === '|' && backslashes % 2 === 0) {
      cells.push(current.trim())
      current = ''
    } else {
      current += char
    }
    backslashes = char === '\\' ? backslashes + 1 : 0
  }
  cells.push(current.trim())
  return cells
}

function renderRow(cells: readonly string[]): string {
  return `| ${cells.join(' | ')} |`
}

function isTableLine(line: string | undefined): boolean {
  return line !== undefined && line.includes('|') && line.trim() !== ''
}

function isSeparatorLine(line: string): boolean {
  return splitCells(line).every((cell) => SEPARATOR_CELL.test(cell))
}

/** The table holding line `caret`: a header, its delimiter row, and the body rows under it. */
function tableAt(lines: readonly string[], caret: number): Table | null {
  if (!isTableLine(lines[caret])) {
    return null
  }
  let first = caret
  while (first > 0 && isTableLine(lines[first - 1])) {
    first--
  }
  const separator = first + 1
  if (
    separator >= lines.length ||
    !isTableLine(lines[separator]) ||
    !isSeparatorLine(lines[separator])
  ) {
    return null
  }
  let last = separator
  while (last < lines.length - 1 && isTableLine(lines[last + 1])) {
    last++
  }
  return { first, separator, last }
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

function planRowInsert(
  lines: string[],
  table: Table,
  caret: number,
  above: boolean
): RowPlan | null {
  const columns = splitCells(lines[table.first]).length
  const row = renderRow(Array(columns).fill(''))
  if (above) {
    // The header and delimiter rows cannot have a row above them.
    if (caret <= table.separator) {
      return null
    }
    return {
      lines: [...lines.slice(0, caret), row, ...lines.slice(caret)],
      caretLine: caret
    }
  }
  // Below the delimiter row, a new row is the first body row.
  const after = caret <= table.separator ? table.separator : caret
  return {
    lines: [...lines.slice(0, after + 1), row, ...lines.slice(after + 1)],
    caretLine: after + 1
  }
}

function planRowDelete(lines: string[], table: Table, caret: number): RowPlan | null {
  if (caret <= table.separator) {
    return null
  }
  const next = lines.filter((_, index) => index !== caret)
  return { lines: next, caretLine: Math.min(caret, next.length - 1) }
}

function planColumnInsert(
  lines: string[],
  table: Table,
  caretLine: number,
  caretCell: number,
  side: 'left' | 'right'
): RowPlan {
  const next = lines.map((line, index) => {
    const cells = splitCells(line)
    const at = Math.min(side === 'left' ? caretCell : caretCell + 1, cells.length)
    const fill = index === table.separator ? '---' : ''
    return renderRow([...cells.slice(0, at), fill, ...cells.slice(at)])
  })
  return { lines: next, caretLine }
}

function planColumnDelete(
  lines: string[],
  table: Table,
  caretLine: number,
  caretCell: number
): RowPlan | null {
  const columns = splitCells(lines[table.first]).length
  if (columns <= 1) {
    return null
  }
  const next = lines.map((line) => {
    const cells = splitCells(line)
    return renderRow(cells.filter((_, index) => index !== Math.min(caretCell, cells.length - 1)))
  })
  return { lines: next, caretLine }
}

function planFor(
  lines: string[],
  table: Table,
  caretLine: number,
  caretCell: number,
  operation: Exclude<TableOperation, 'deleteTable'>
): RowPlan | null {
  switch (operation) {
    case 'insertRowAbove':
      return planRowInsert(lines, table, caretLine, true)
    case 'insertRowBelow':
      return planRowInsert(lines, table, caretLine, false)
    case 'insertColumnLeft':
      return planColumnInsert(lines, table, caretLine, caretCell, 'left')
    case 'insertColumnRight':
      return planColumnInsert(lines, table, caretLine, caretCell, 'right')
    case 'deleteRow':
      return planRowDelete(lines, table, caretLine)
    case 'deleteColumn':
      return planColumnDelete(lines, table, caretLine, caretCell)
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
  const table = tableAt(lines, caretLine)
  if (table === null) {
    return null
  }
  const blockStart = lineOffset(lines, table.first)
  const tableLines = lines.slice(table.first, table.last + 1)
  const blockEnd = blockStart + tableLines.join('\n').length
  if (operation === 'deleteTable') {
    // The table's own newline goes with it, so no empty line is left behind.
    const to = blockEnd + (text[blockEnd] === '\n' ? 1 : 0)
    return {
      from: blockStart,
      to,
      insert: '',
      selectionStart: blockStart,
      selectionEnd: blockStart
    }
  }
  const lineStart = text.lastIndexOf('\n', caretOffset - 1) + 1
  const caretCell = cellIndexAt(lines[caretLine], caretOffset - lineStart)
  const local: Table = {
    first: 0,
    separator: table.separator - table.first,
    last: table.last - table.first
  }
  const plan = planFor(tableLines, local, caretLine - table.first, caretCell, operation)
  if (plan === null) {
    return null
  }
  const caretAt =
    blockStart + lineOffset(plan.lines, plan.caretLine) + plan.lines[plan.caretLine].length
  return {
    from: blockStart,
    to: blockEnd,
    insert: plan.lines.join('\n'),
    selectionStart: caretAt,
    selectionEnd: caretAt
  }
}
