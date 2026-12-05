// Each composer line is one paragraph, so the markdown source is read line by line.
export type MarkdownSourceLine =
  | { kind: 'text' }
  | { kind: 'heading'; level: number; markerLength: number }
  | { kind: 'listItem'; indent: string; marker: string; markerLength: number; empty: boolean }
  | { kind: 'fence'; opens: boolean; fence: string }
  | { kind: 'code' }
  | { kind: 'tableRow'; cells: number; separator: boolean }

export type MarkdownLineContinuation =
  | { kind: 'none' }
  | { kind: 'clearMarker' }
  | { kind: 'insertLines'; lines: readonly string[]; caretLine: number; caretColumn: number }

type OpenFence = { char: string; length: number }

// CommonMark: a fence opener is at most three spaces deep; a backtick opener's info string has
// no backticks. A closer is at most three spaces deep, uses the opener's character with at least
// its length, and has nothing but whitespace after it.
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})\s*$/
const HEADING = /^(#{1,6}) /
const LIST_ITEM = /^(\s*)([-*+]|\d+\.) /
const TABLE_ROW_OUTER = /^\s*\|.*\|\s*$/
// GFM: a delimiter row has one or more hyphens per cell; outer pipes are optional.
const TABLE_SEPARATOR_OUTER = /^\s*\|(\s*:?-+:?\s*\|)+\s*$/
const TABLE_SEPARATOR_BARE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/
// Blocks that end a table, so a line starting one is not a row (GFM).
const BLOCK_QUOTE = /^ {0,3}>/
const THEMATIC_BREAK = /^ {0,3}([-*_])([ \t]*\1){2,}[ \t]*$/
// Column after "| " in a new body row, where the caret goes so typing fills the first cell.
const BODY_CARET_COLUMN = 2

/** Pipes that are cell delimiters: a pipe preceded by an even run of backslashes. */
function unescapedPipes(text: string): number {
  let count = 0
  let backslashes = 0
  for (const char of text) {
    if (char === '|' && backslashes % 2 === 0) {
      count += 1
    }
    backslashes = char === '\\' ? backslashes + 1 : 0
  }
  return count
}

/** Removes the row's outer delimiters, and only those: a trailing pipe that is escaped stays. */
function stripOuterPipes(line: string): string {
  let inner = line.trim()
  if (inner.startsWith('|')) {
    inner = inner.slice(1)
  }
  const trailing = /(\\*)\|$/.exec(inner)
  if (trailing && trailing[1].length % 2 === 0) {
    inner = inner.slice(0, -1)
  }
  return inner
}

function tableCellCount(line: string): number {
  return unescapedPipes(stripOuterPipes(line)) + 1
}

function isSeparatorText(line: string): boolean {
  return TABLE_SEPARATOR_OUTER.test(line) || (line.includes('|') && TABLE_SEPARATOR_BARE.test(line))
}

// GFM: a header starts a table only when the delimiter row below has the same number of cells.
function isDelimiterFor(header: string, next: string | undefined): boolean {
  return (
    next !== undefined && isSeparatorText(next) && tableCellCount(next) === tableCellCount(header)
  )
}

function tableRowRole(
  line: string,
  previous: MarkdownSourceLine | undefined,
  next: string | undefined
): MarkdownSourceLine | null {
  const outer = TABLE_ROW_OUTER.test(line)
  const continues = previous?.kind === 'tableRow'
  // GFM: a table runs until a blank line or another block, so any nonblank line under a row is a row.
  // Without outer pipes, a line starts a table only as a header above a delimiter.
  const joinsTable =
    continues && line.trim() !== '' && !BLOCK_QUOTE.test(line) && !THEMATIC_BREAK.test(line)
  const startsTable =
    unescapedPipes(line) > 0 &&
    !BLOCK_QUOTE.test(line) &&
    !THEMATIC_BREAK.test(line) &&
    isDelimiterFor(line, next)
  if (!outer && !joinsTable && !startsTable) {
    return null
  }
  return {
    kind: 'tableRow',
    cells: tableCellCount(line),
    separator: isSeparatorText(line) && (outer || continues)
  }
}

function textLineRole(
  line: string,
  previous: MarkdownSourceLine | undefined,
  next: string | undefined
): MarkdownSourceLine {
  const heading = HEADING.exec(line)
  if (heading) {
    return { kind: 'heading', level: heading[1].length, markerLength: heading[0].length }
  }
  // CommonMark: a thematic break wins over a list item, so "- - -" is a rule, not a list.
  if (THEMATIC_BREAK.test(line)) {
    return { kind: 'text' }
  }
  const item = LIST_ITEM.exec(line)
  if (item) {
    return {
      kind: 'listItem',
      indent: item[1],
      marker: item[2],
      markerLength: item[0].length,
      empty: line.slice(item[0].length).trim() === ''
    }
  }
  return tableRowRole(line, previous, next) ?? { kind: 'text' }
}

export function classifyMarkdownLines(lines: readonly string[]): MarkdownSourceLine[] {
  const roles: MarkdownSourceLine[] = []
  let openFence: OpenFence | null = null
  lines.forEach((line, index) => {
    if (openFence !== null) {
      const close = FENCE_CLOSE.exec(line)
      if (close && close[1][0] === openFence.char && close[1].length >= openFence.length) {
        openFence = null
        roles.push({ kind: 'fence', opens: false, fence: close[1] })
      } else {
        roles.push({ kind: 'code' })
      }
      return
    }
    const open = FENCE_OPEN.exec(line)
    if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
      openFence = { char: open[1][0], length: open[1].length }
      roles.push({ kind: 'fence', opens: true, fence: open[1] })
      return
    }
    roles.push(textLineRole(line, roles[index - 1], lines[index + 1]))
  })
  return roles
}

/**
 * Column count of the table holding row `index`. Body rows may be ragged, so a new row takes the
 * header's count: the header is the row above the delimiter row.
 */
function tableColumnCount(
  roles: readonly MarkdownSourceLine[],
  index: number,
  ownCells: number
): number {
  for (let i = index; i > 0 && roles[i].kind === 'tableRow'; i--) {
    const current = roles[i]
    const above = roles[i - 1]
    if (current.kind === 'tableRow' && current.separator && above.kind === 'tableRow') {
      return above.cells
    }
  }
  return ownCells
}

function separatorRow(cells: number): string {
  return `|${' --- |'.repeat(cells)}`
}

function bodyRow(cells: number): string {
  return `|${'   |'.repeat(cells)}`
}

/**
 * What Shift+Enter at the end of line `index` adds; the caller has checked the caret is there.
 * `lineHasInlineContent` is true when the line holds nodes that are not text (a reference pill),
 * which makes a list item with no text still non-empty.
 */
export function markdownLineContinuation(
  lines: readonly string[],
  index: number,
  lineHasInlineContent = false
): MarkdownLineContinuation {
  const roles = classifyMarkdownLines(lines)
  const role = roles[index]
  if (role.kind === 'listItem') {
    if (role.empty && !lineHasInlineContent) {
      return { kind: 'clearMarker' }
    }
    const marker = /^\d+\.$/.test(role.marker)
      ? `${Number.parseInt(role.marker, 10) + 1}.`
      : role.marker
    const next = `${role.indent}${marker} `
    return { kind: 'insertLines', lines: [next], caretLine: 0, caretColumn: next.length }
  }
  if (role.kind === 'tableRow') {
    const above = roles[index - 1]
    const below = roles[index + 1]
    const columns = tableColumnCount(roles, index, role.cells)
    if (!role.separator && above?.kind !== 'tableRow') {
      if (below?.kind === 'tableRow' && below.separator) {
        return { kind: 'none' }
      }
      return {
        kind: 'insertLines',
        lines: [separatorRow(columns), bodyRow(columns)],
        caretLine: 1,
        caretColumn: BODY_CARET_COLUMN
      }
    }
    return {
      kind: 'insertLines',
      lines: [bodyRow(columns)],
      caretLine: 0,
      caretColumn: BODY_CARET_COLUMN
    }
  }
  if (
    role.kind === 'fence' &&
    role.opens &&
    !roles.slice(index + 1).some((r) => r.kind === 'fence')
  ) {
    return { kind: 'insertLines', lines: ['', role.fence], caretLine: 0, caretColumn: 0 }
  }
  return { kind: 'none' }
}

export const LIST_INDENT_WIDTH = 4

/**
 * Tab and Shift+Tab move a list item one level in or out. `insert` goes at the line start and
 * `remove` is the exact leading text that leaves it (one tab, or up to four spaces). Null when
 * the line is not a list item.
 */
export function listItemIndent(
  lines: readonly string[],
  index: number,
  direction: 'in' | 'out'
): { insert: string; remove: string } | null {
  if (classifyMarkdownLines(lines)[index]?.kind !== 'listItem') {
    return null
  }
  if (direction === 'in') {
    return { insert: ' '.repeat(LIST_INDENT_WIDTH), remove: '' }
  }
  const line = lines[index]
  const remove = line.startsWith('\t') ? '\t' : (line.match(/^ {1,4}/)?.[0] ?? '')
  return { insert: '', remove }
}
