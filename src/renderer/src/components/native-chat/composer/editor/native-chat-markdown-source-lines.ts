// Each composer line is one paragraph, so the markdown source is read line by line.
export type MarkdownSourceLine =
  | { kind: 'text' }
  | { kind: 'heading'; level: number; markerLength: number }
  | { kind: 'listItem'; indent: string; marker: string; markerLength: number; empty: boolean }
  | { kind: 'fence'; opens: boolean; ticks: number }
  | { kind: 'code' }
  | { kind: 'tableRow'; cells: number; separator: boolean }

export type MarkdownLineContinuation =
  | { kind: 'none' }
  | { kind: 'clearMarker' }
  | { kind: 'insertLines'; lines: readonly string[]; caretLine: number }

// CommonMark: an opener is at most three spaces deep and its info string has no backticks;
// a closer is at most three spaces deep with nothing but whitespace after the backticks.
const FENCE_OPEN = /^ {0,3}(`{3,})[^`]*$/
const FENCE_CLOSE = /^ {0,3}(`{3,})\s*$/
const HEADING = /^(#{1,6}) /
const LIST_ITEM = /^(\s*)([-*+]|\d+\.) /
const TABLE_ROW = /^\s*\|.*\|\s*$/
const TABLE_SEPARATOR = /^\s*\|(\s*:?-+:?\s*\|)+\s*$/

function tableCellCount(line: string): number {
  const inner = line.trim().slice(1, -1)
  let cells = 1
  let backslashes = 0
  for (const char of inner) {
    if (char === '|' && backslashes % 2 === 0) {
      cells += 1
    }
    backslashes = char === '\\' ? backslashes + 1 : 0
  }
  return cells
}

export function classifyMarkdownLines(lines: readonly string[]): MarkdownSourceLine[] {
  let openTicks: number | null = null
  return lines.map((line): MarkdownSourceLine => {
    if (openTicks === null) {
      const open = FENCE_OPEN.exec(line)
      if (open) {
        openTicks = open[1].length
        return { kind: 'fence', opens: true, ticks: openTicks }
      }
    } else {
      const close = FENCE_CLOSE.exec(line)
      if (close && close[1].length >= openTicks) {
        const ticks = close[1].length
        openTicks = null
        return { kind: 'fence', opens: false, ticks }
      }
      return { kind: 'code' }
    }
    const heading = HEADING.exec(line)
    if (heading) {
      return { kind: 'heading', level: heading[1].length, markerLength: heading[0].length }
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
    if (TABLE_ROW.test(line)) {
      return {
        kind: 'tableRow',
        cells: tableCellCount(line),
        separator: TABLE_SEPARATOR.test(line)
      }
    }
    return { kind: 'text' }
  })
}

function separatorRow(cells: number): string {
  return `|${' --- |'.repeat(cells)}`
}

function bodyRow(cells: number): string {
  return `|${'   |'.repeat(cells)}`
}

/** What Shift+Enter at the end of line `index` adds; the caller has checked the caret is there. */
export function markdownLineContinuation(
  lines: readonly string[],
  index: number
): MarkdownLineContinuation {
  const roles = classifyMarkdownLines(lines)
  const role = roles[index]
  if (role.kind === 'listItem') {
    if (role.empty) {
      return { kind: 'clearMarker' }
    }
    const marker = /^\d+\.$/.test(role.marker)
      ? `${Number.parseInt(role.marker, 10) + 1}.`
      : role.marker
    return { kind: 'insertLines', lines: [`${role.indent}${marker} `], caretLine: 0 }
  }
  if (role.kind === 'tableRow') {
    const above = roles[index - 1]
    const below = roles[index + 1]
    if (!role.separator && above?.kind !== 'tableRow') {
      if (below?.kind === 'tableRow' && below.separator) {
        return { kind: 'none' }
      }
      return {
        kind: 'insertLines',
        lines: [separatorRow(role.cells), bodyRow(role.cells)],
        caretLine: 1
      }
    }
    return { kind: 'insertLines', lines: [bodyRow(role.cells)], caretLine: 0 }
  }
  if (
    role.kind === 'fence' &&
    role.opens &&
    !roles.slice(index + 1).some((r) => r.kind === 'fence')
  ) {
    return { kind: 'insertLines', lines: ['', '`'.repeat(role.ticks)], caretLine: 0 }
  }
  return { kind: 'none' }
}
