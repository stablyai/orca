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

const LINE_PREFIX: Record<LinePrefixCommand, RegExp> = {
  bulletList: /^(\s*)[-*+] (?!\[[ xX]\] )/,
  numberedList: /^(\s*)\d{1,9}[.)] /,
  taskList: /^(\s*)[-*+] \[[ xX]\] /,
  quote: /^(\s*)> /
}

// A tenth digit makes a number text, not a list marker.
const ANY_LINE_PREFIX = /^(\s*)(?:[-*+] (?:\[[ xX]\] )?|\d{1,9}[.)] |> )/
const NUMBERED_ITEM = /^[ \t]*(\d{1,9})[.)] /
const NEST_MARKER = /^(?:[-*+]|\d{1,9}[.)]) +/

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

/** Lines no style or marker may touch: code, rules, definitions and HTML. */
export function literalLines(nodes: readonly Nodes[]): Set<number> {
  return linesOf(
    nodes.filter(
      ({ type, position }) =>
        type === 'code' ||
        type === 'thematicBreak' ||
        type === 'definition' ||
        (type === 'html' && position!.start.column === 1)
    )
  )
}

/** Lines a list or heading marker would break: the literal ones, tables and underlined headings. */
export function unmarkableLines(nodes: readonly Nodes[]): Set<number> {
  const setext = nodes.filter(
    ({ type, position }) => type === 'heading' && position!.end.line > position!.start.line
  )
  const whole = linesOf([...nodes.filter(({ type }) => type === 'table'), ...setext])
  return new Set([...literalLines(nodes), ...whole])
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
function nextNumber(above: readonly string[], indent: number): number {
  for (let at = above.length - 1; at >= 0; at--) {
    const line = above[at]
    const width = columns(leadingSpace(line))
    if (line.trim() === '' || width > indent) {
      continue
    }
    const item = width === indent ? NUMBERED_ITEM.exec(line) : null
    return item ? Number(item[1]) + 1 : 1
  }
  return 1
}

/** Numbers each nesting level on its own: a new deeper level starts at 1, a returning one goes on. */
function numberer(above: readonly string[]): (indent: number) => string {
  const levels: { indent: number; next: number }[] = []
  return (indent) => {
    while (levels.length > 0 && levels.at(-1)!.indent > indent) {
      levels.pop()
    }
    if (levels.at(-1)?.indent !== indent) {
      levels.push({ indent, next: levels.length > 0 ? 1 : nextNumber(above, indent) })
    }
    return `${levels.at(-1)!.next++}. `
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
  return marker ? columns(space) + marker[0].length : null
}

/** The new lines for the selection, then for the unselected lines nested under it that must move. */
function addLinePrefix(
  command: LinePrefixCommand,
  lines: readonly string[],
  above: readonly string[],
  below: readonly string[],
  literal: (index: number) => boolean
): { selected: string[]; moved: string[] } {
  const number = numberer(above)
  const nest = nester()
  const selected = lines.map((line, index) => {
    if (literal(index)) {
      // A quote goes around code from the margin; a list leaves such a line as it is.
      return command === 'quote' ? `${LINE_MARKERS.quote}${line}` : line
    }
    const prefix = ANY_LINE_PREFIX.exec(line)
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
  const marked = (line: string, index: number): boolean =>
    pattern.test(line) && (quote ? quoted.has(first + index) : !literal(index))
  if (!quote && block.lines.every((_, index) => literal(index))) {
    return edit(start, start, '', start, end)
  }
  if (block.lines.every((line, index) => marked(line, index) || (!quote && literal(index)))) {
    return transformLines(text, start, end, (lines) =>
      lines.map((line, index) => (marked(line, index) ? line.replace(pattern, '$1') : line))
    )
  }
  const above = text.slice(0, block.start).split('\n').slice(0, -1)
  const below = block.end < text.length ? text.slice(block.end + 1).split('\n') : []
  const { selected, moved } = addLinePrefix(command, block.lines, above, below, literal)
  const replaced = below.slice(0, moved.length).reduce((sum, line) => sum + line.length + 1, 0)
  return edit(
    block.start,
    block.end + replaced,
    [...selected, ...moved].join('\n'),
    block.start,
    block.start + selected.join('\n').length
  )
}
