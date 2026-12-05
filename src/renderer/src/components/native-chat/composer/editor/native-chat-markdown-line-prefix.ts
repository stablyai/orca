import type { Nodes } from 'mdast'
import type { MarkdownTextChange } from '../../../../../../shared/native-chat/input/composer/native-chat-markdown-line-edits'
import {
  columns,
  leadingSpace
} from '../../../../../../shared/native-chat/input/composer/native-chat-markdown-lines'
import { markdownNodes } from './markdown/native-chat-composer-markdown-syntax'

/** Replaces text in [from, to) with `insert`, then selects [selectionStart, selectionEnd). */
export type MarkdownFormatEdit = {
  from: number
  to: number
  insert: string
  selectionStart: number
  selectionEnd: number
  /** The same edit as exact changes, for one that removes text which may repeat. */
  changes?: MarkdownTextChange[]
}

export type LinePrefixCommand = 'bulletList' | 'numberedList' | 'taskList' | 'quote'

// A space or a tab ends a list marker; a quote's `>` needs neither.
const LINE_PREFIX: Record<LinePrefixCommand, RegExp> = {
  bulletList: /^(\s*)[-*+][ \t]+(?![ \t]|\[[ xX]\][ \t])/,
  numberedList: /^(\s*)\d{1,9}[.)][ \t]+/,
  taskList: /^(\s*)[-*+][ \t]+\[[ xX]\][ \t]+/,
  quote: /^(\s*)>[ \t]?/
}

// A tenth digit makes a number text, not a list marker.
const ANY_LINE_PREFIX = /^(\s*)(?:[-*+][ \t]+(?:\[[ xX]\][ \t]+)?|\d{1,9}[.)][ \t]+|>[ \t]?)/
const NUMBERED_ITEM = /^[ \t]*(\d{1,9})[.)][ \t]/
const NEST_MARKER = /^(?:[-*+]|\d{1,9}[.)])[ \t]+/
const MAX_ITEM_NUMBER = 999_999_999

const LINE_MARKERS: Record<Exclude<LinePrefixCommand, 'numberedList'>, string> = {
  bulletList: '- ',
  taskList: '- [ ] ',
  quote: '> '
}

export function edit(
  from: number,
  to: number,
  insert: string,
  selectionStart: number,
  selectionEnd: number
): MarkdownFormatEdit {
  return { from, to, insert, selectionStart, selectionEnd }
}

/** The numbers, from 0, of the lines the given nodes cover, a code block's fences included. */
export function linesOf(nodes: readonly Nodes[]): Set<number> {
  const lines = new Set<number>()
  for (const { position } of nodes) {
    for (let line = position!.start.line; line <= position!.end.line; line++) {
      lines.add(line - 1)
    }
  }
  return lines
}

/** HTML that stands as a block, in a quote or list item too, rather than a tag inside a line. */
function htmlBlocks(nodes: readonly Nodes[]): Nodes[] {
  return nodes.flatMap((node) =>
    node.type === 'root' || node.type === 'blockquote' || node.type === 'listItem'
      ? node.children.filter(({ type, position }) => type === 'html' && position)
      : []
  )
}

/** Lines no style or marker may touch: code, rules, definitions and HTML. */
export function literalLines(nodes: readonly Nodes[]): Set<number> {
  return linesOf([
    ...nodes.filter(
      ({ type }) => type === 'code' || type === 'thematicBreak' || type === 'definition'
    ),
    ...htmlBlocks(nodes)
  ])
}

/** Lines a list or heading marker would break: the literal ones, tables, underlined headings, and
 *  the lines a code span runs on to, where the marker would land inside the span. */
export function unmarkableLines(nodes: readonly Nodes[]): Set<number> {
  const setext = nodes.filter(
    ({ type, position }) => type === 'heading' && position!.end.line > position!.start.line
  )
  const lines = new Set([
    ...literalLines(nodes),
    ...linesOf([...nodes.filter(({ type }) => type === 'table'), ...setext])
  ])
  for (const { type, position } of nodes) {
    if (type === 'inlineCode') {
      // Lines count from 1 here and from 0 in the set, so this is the span's second line on.
      for (let line = position!.start.line; line < position!.end.line; line++) {
        lines.add(line)
      }
    }
  }
  return lines
}

type LineBlock = { start: number; end: number; lines: string[] }

/** The whole lines the selection touches. */
export function lineBlock(text: string, start: number, end: number): LineBlock {
  const probe = end > start && text[end - 1] === '\n' ? end - 1 : end
  const blockStart = start === 0 ? 0 : text.lastIndexOf('\n', start - 1) + 1
  const newline = text.indexOf('\n', probe)
  const blockEnd = newline === -1 ? text.length : newline
  return { start: blockStart, end: blockEnd, lines: text.slice(blockStart, blockEnd).split('\n') }
}

export function transformLines(
  text: string,
  start: number,
  end: number,
  transform: (lines: string[]) => string[]
): MarkdownFormatEdit {
  const block = lineBlock(text, start, end)
  const next = transform(block.lines).join('\n')
  return edit(block.start, block.end, next, block.start, block.start + next.length)
}

/** One past the item above at this indent, or 1 when no list at that level reaches the line. */
function nextNumber(
  above: readonly string[],
  indent: number,
  isItem: (line: number) => boolean
): number {
  for (let at = above.length - 1; at >= 0; at--) {
    const line = above[at]
    const width = columns(leadingSpace(line))
    if (line.trim() === '' || width > indent) {
      continue
    }
    // A number the parser reads as paragraph text continues no list.
    const item = width === indent && isItem(at) ? NUMBERED_ITEM.exec(line) : null
    // Past the largest marker, a valid `1.` goes on with the list as well.
    return item && Number(item[1]) < MAX_ITEM_NUMBER ? Number(item[1]) + 1 : 1
  }
  return 1
}

/** Numbers each nesting level on its own: a new deeper level starts at 1, a returning one goes on. */
function numberer(
  above: readonly string[],
  isItem: (line: number) => boolean
): (indent: number) => string {
  const levels: { indent: number; next: number }[] = []
  return (indent) => {
    while (levels.length > 0 && levels.at(-1)!.indent > indent) {
      levels.pop()
    }
    if (levels.at(-1)?.indent !== indent) {
      levels.push({ indent, next: levels.length > 0 ? 1 : nextNumber(above, indent, isItem) })
    }
    const level = levels.at(-1)!
    level.next = level.next > MAX_ITEM_NUMBER ? 1 : level.next
    return `${level.next++}. `
  }
}

type Level = { indent: number; content: number | null; movedContent: number }

/** Moves each nested line with the item above it, so a wider or narrower marker keeps the nesting. */
function nester() {
  const levels: Level[] = []
  return {
    top: (): number | undefined => levels[0]?.indent,
    indent(from: number): number {
      while (levels.length > 0 && levels.at(-1)!.indent >= from) {
        levels.pop()
      }
      const parent = levels.at(-1)
      if (!parent) {
        return from
      }
      const shift = parent.content === null ? 0 : parent.movedContent - parent.content
      return Math.max(parent.movedContent, from + shift)
    },
    push(level: Level): void {
      levels.push(level)
    }
  }
}

/** The column the text of the line's list marker starts at, or null without one. */
function contentColumn(line: string): number | null {
  const space = leadingSpace(line)
  const marker = NEST_MARKER.exec(line.slice(space.length))
  return marker ? columns(space + marker[0]) : null
}

/** The new lines for the selection, then for the unselected lines nested under it that must move. */
function addLinePrefix(
  command: LinePrefixCommand,
  lines: readonly string[],
  above: readonly string[],
  below: readonly string[],
  literal: (index: number) => boolean,
  parsedMarker: (index: number) => boolean,
  itemAbove: (line: number) => boolean
): { selected: string[]; moved: string[] } {
  const number = numberer(above, itemAbove)
  const nest = nester()
  const selected = lines.map((line, index) => {
    if (literal(index)) {
      // A quote goes around code from the margin; a list keeps such a line, only moving it with
      // the item that holds it.
      if (command === 'quote') {
        return `${LINE_MARKERS.quote}${line}`
      }
      const space = leadingSpace(line)
      const to = line.trim() === '' ? columns(space) : nest.indent(columns(space))
      return to === columns(space) ? line : `${' '.repeat(to)}${line.slice(space.length)}`
    }
    // Only a marker the parser reads is replaced; one that is text stays in the line.
    const prefix = parsedMarker(index) ? ANY_LINE_PREFIX.exec(line) : null
    const indent = prefix ? prefix[1] : /^\s*/.exec(line)![0]
    const rest = line.slice(prefix ? prefix[0].length : indent.length)
    if (command === 'quote') {
      return `${indent}${LINE_MARKERS.quote}${rest}`
    }
    // Nesting goes by columns, as markdown counts a tab.
    const column = columns(indent)
    const marker = command === 'numberedList' ? number(column) : LINE_MARKERS[command]
    const moved = nest.indent(column)
    // A task's checkbox is its text; only the bullet sets where nested items go.
    const width = command === 'numberedList' ? marker.length : LINE_MARKERS.bulletList.length
    nest.push({ indent: column, content: contentColumn(line), movedContent: moved + width })
    return `${' '.repeat(moved)}${marker}${rest}`
  })
  const moved: string[] = []
  let changed = 0
  for (const line of below) {
    const space = leadingSpace(line)
    const indent = columns(space)
    const root = nest.top()
    if (line.trim() !== '' && (root === undefined || indent <= root)) {
      break
    }
    if (line.trim() === '') {
      moved.push(line)
      continue
    }
    const to = nest.indent(indent)
    const content = contentColumn(line)
    if (content !== null) {
      nest.push({ indent, content, movedContent: to + content - indent })
    }
    moved.push(`${' '.repeat(to)}${line.slice(space.length)}`)
    changed = to === indent ? changed : moved.length
  }
  return { selected, moved: moved.slice(0, changed) }
}

/** The selected lines without their markers, then the unselected lines nested under them, moved
 *  out by as much as a list marker took, so a table or code in an item does not become code. */
function removeLinePrefix(
  lines: readonly string[],
  below: readonly string[],
  pattern: RegExp,
  marked: (line: string, index: number) => boolean,
  list: boolean
): { selected: string[]; moved: string[] } {
  let parent: { content: number; shift: number } | null = null
  // The line moved out of the item, the line itself when blank, or null when not in the item.
  const outdent = (line: string): string | null => {
    if (!parent || line.trim() === '') {
      return parent ? line : null
    }
    const space = leadingSpace(line)
    const width = columns(space)
    return width >= parent.content
      ? `${' '.repeat(width - parent.shift)}${line.slice(space.length)}`
      : null
  }
  const selected = lines.map((line, index) => {
    if (!marked(line, index)) {
      const out = outdent(line)
      parent = out === null ? null : parent
      return out ?? line
    }
    const indent = columns(pattern.exec(line)![1])
    // A task's checkbox is its text: what it holds lines up after the bullet.
    const content = contentColumn(line)
    parent = list && content !== null ? { content, shift: content - indent } : null
    return line.replace(pattern, '$1')
  })
  const moved: string[] = []
  let changed = 0
  for (const line of below) {
    const out = outdent(line)
    if (out === null) {
      break
    }
    moved.push(out)
    changed = out === line ? changed : moved.length
  }
  return { selected, moved: moved.slice(0, changed) }
}

/** Adds the list or quote marker to the selected lines, or removes it when all of them have it. */
export function linePrefixEdit(
  text: string,
  start: number,
  end: number,
  command: LinePrefixCommand
): MarkdownFormatEdit {
  const block = lineBlock(text, start, end)
  const pattern = LINE_PREFIX[command]
  const nodes = markdownNodes(text)
  const first = text.slice(0, block.start).split('\n').length - 1
  const quote = command === 'quote'
  const code = quote ? linesOf(nodes.filter(({ type }) => type === 'code')) : unmarkableLines(nodes)
  const literal = (index: number): boolean => code.has(first + index)
  // A marker counts only where the parser reads it, so a `>` or `-` that is code stays.
  const quoted = linesOf(nodes.filter(({ type }) => type === 'blockquote'))
  // `2. x` under a paragraph is text, as a list may break into one only at `1.`.
  const items = new Set(
    nodes.flatMap(({ type, position }) => (type === 'listItem' ? [position!.start.line - 1] : []))
  )
  const parsedMarker = (index: number): boolean =>
    items.has(first + index) || quoted.has(first + index)
  const marked = (line: string, index: number): boolean =>
    pattern.test(line) &&
    (quote ? quoted.has(first + index) : items.has(first + index) && !literal(index))
  if (!quote && block.lines.every((_, index) => literal(index))) {
    return edit(start, start, '', start, end)
  }
  const above = text.slice(0, block.start).split('\n').slice(0, -1)
  const below = block.end < text.length ? text.slice(block.end + 1).split('\n') : []
  const removing = block.lines.every(
    (line, index) => marked(line, index) || (!quote && literal(index))
  )
  const { selected, moved } = removing
    ? removeLinePrefix(block.lines, below, pattern, marked, !quote)
    : addLinePrefix(command, block.lines, above, below, literal, parsedMarker, (line) =>
        items.has(line)
      )
  const replaced = below.slice(0, moved.length).reduce((sum, line) => sum + line.length + 1, 0)
  return edit(
    block.start,
    block.end + replaced,
    [...selected, ...moved].join('\n'),
    block.start,
    block.start + selected.join('\n').length
  )
}
