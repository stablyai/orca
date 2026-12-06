import type { Nodes } from 'mdast'
import type { MarkdownTextChange } from '../../../../../../shared/native-chat/input/composer/native-chat-markdown-line-edits'
import {
  caretInLines,
  columns,
  leadingSpace,
  lineBlock
} from '../../../../../../shared/native-chat/input/composer/native-chat-markdown-lines'
import { markdownNodes, shownText } from './markdown/native-chat-composer-markdown-syntax'
import { contentColumn, nester, numberer, reindented } from './native-chat-markdown-list-nesting'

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

// A space or a tab ends a list marker; a quote's `>` needs neither. Whether a `[x]` is a task's
// checkbox or text is the parser's call, made before these are tried.
const TASK_PREFIX = /^([ \t]*)(?:[-*+]|\d{1,9}[.)])[ \t]+\[[ xX]\][ \t]+/
const LINE_PREFIX: Record<LinePrefixCommand, RegExp> = {
  bulletList: /^([ \t]*)[-*+][ \t]+/,
  numberedList: /^([ \t]*)\d{1,9}[.)][ \t]+/,
  taskList: TASK_PREFIX,
  quote: /^([ \t]*)>[ \t]?/
}

// A tenth digit makes a number text, not a list marker.
const ANY_LINE_PREFIX = /^([ \t]*)(?:(?:[-*+]|\d{1,9}[.)])[ \t]+|>[ \t]?)/

/** What the parser reads at a line's start: a task's marker and checkbox, another list or quote
 *  marker, or none, when what looks like one is text. */
type ParsedMarker = 'task' | 'marker' | null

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

/** The text of every code block, code span and piece of HTML, in order, and of the HTML that stands
 *  as a block: a marker must not move their spaces, split them or make inline HTML a block. */
export function literalValues(nodes: readonly Nodes[]): string {
  const values = (list: readonly Nodes[]) =>
    list.flatMap((node) =>
      node.type === 'code' || node.type === 'inlineCode' || node.type === 'html'
        ? [`${node.type}:${node.value}`]
        : []
    )
  return JSON.stringify([values(nodes), values(htmlBlocks(nodes))])
}

export function transformLines(
  text: string,
  start: number,
  end: number,
  transform: (lines: string[]) => string[]
): MarkdownFormatEdit {
  const block = lineBlock(text, start, end)
  const lines = transform(block.lines)
  const next = lines.join('\n')
  if (start === end && lines.length === block.lines.length) {
    const caret = caretInLines(text, start, block.start, lines)
    return edit(block.start, block.end, next, caret, caret)
  }
  return edit(block.start, block.end, next, block.start, block.start + next.length)
}

/** The new lines for the selection, then for the unselected lines nested under it that must move. */
function addLinePrefix(
  command: LinePrefixCommand,
  lines: readonly string[],
  above: readonly string[],
  below: readonly string[],
  literal: (index: number) => boolean,
  parsedMarker: (index: number) => ParsedMarker,
  itemAbove: (line: number) => boolean
): { selected: string[]; moved: string[] } {
  const number = numberer(above, itemAbove)
  const nest = nester()
  // The list item a quote replaces: its text lines go into the quote with it.
  let held: { indent: string; content: number } | null = null
  const heldLine = (line: string): string | null => {
    const space = leadingSpace(line)
    const column = columns(space)
    if (!held || (line.trim() !== '' && column < held.content)) {
      held = null
      return null
    }
    return `${held.indent}${LINE_MARKERS.quote}${reindented(line, held.content, 0)}`
  }
  const selected = lines.map((line, index) => {
    if (literal(index)) {
      // A quote goes around code from the margin, or the item it replaces; a list keeps such a
      // line, only moving it with the item that holds it.
      if (command === 'quote') {
        return heldLine(line) ?? `${LINE_MARKERS.quote}${line}`
      }
      const from = columns(leadingSpace(line))
      return line.trim() === '' ? line : nest.move(line, from, nest.indent(from))
    }
    // A blank line between selected lines stays blank; only an empty line alone gets a marker.
    if (command !== 'quote' && line.trim() === '' && lines.length > 1) {
      return line
    }
    // Only a marker the parser reads is replaced; one that is text stays in the line. A task
    // keeps its checkbox when it stays a task.
    const kind = parsedMarker(index)
    const strip = kind === 'task' && command !== 'taskList' ? TASK_PREFIX : ANY_LINE_PREFIX
    const prefix = kind ? strip.exec(line) : null
    // Markdown indents with spaces and tabs only; a no-break space is text.
    const indent = prefix ? prefix[1] : leadingSpace(line)
    const rest = line.slice(prefix ? prefix[0].length : indent.length)
    if (command === 'quote') {
      const item = prefix && !prefix[0].trimStart().startsWith('>') ? contentColumn(line) : null
      if (item === null) {
        const kept = prefix ? null : heldLine(line)
        held = prefix ? null : held
        return kept ?? `${indent}${LINE_MARKERS.quote}${rest}`
      }
      held = { indent, content: item }
      return `${indent}${LINE_MARKERS.quote}${rest}`
    }
    // Nesting goes by columns, as markdown counts a tab.
    const column = columns(indent)
    const marker =
      command === 'numberedList'
        ? number(column)
        : kind === 'task' && command === 'taskList'
          ? LINE_MARKERS.bulletList
          : LINE_MARKERS[command]
    const moved = nest.indent(column)
    // A task's checkbox is its text; only the bullet sets where nested items go.
    const width = command === 'numberedList' ? marker.length : LINE_MARKERS.bulletList.length
    nest.push({ indent: column, content: contentColumn(line), movedContent: moved + width })
    return `${' '.repeat(moved)}${marker}${rest}`
  })
  const moved: string[] = []
  let changed = 0
  for (const line of below) {
    if (command === 'quote') {
      // The rest of the item a quote replaces goes into the quote with it.
      const quoted = heldLine(line)
      if (quoted === null) {
        break
      }
      moved.push(quoted)
      changed = line.trim() === '' ? changed : moved.length
      continue
    }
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
    moved.push(nest.move(line, indent, to))
    const content = contentColumn(line)
    if (content !== null) {
      nest.push({ indent, content, movedContent: to + content - indent })
    }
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
    return columns(leadingSpace(line)) >= parent.content
      ? reindented(line, parent.content, parent.content - parent.shift)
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
  const itemNodes = nodes.filter((node) => node.type === 'listItem')
  const items = new Set(itemNodes.map(({ position }) => position!.start.line - 1))
  // `- [x] ` with nothing after it is an item holding the text `[x]`, not a task.
  const tasks = new Set(
    itemNodes.flatMap((node) =>
      node.type === 'listItem' && node.checked != null ? [node.position!.start.line - 1] : []
    )
  )
  const parsedMarker = (index: number): ParsedMarker =>
    tasks.has(first + index)
      ? 'task'
      : items.has(first + index) || quoted.has(first + index)
        ? 'marker'
        : null
  const marked = (line: string, index: number): boolean =>
    pattern.test(line) &&
    (quote
      ? quoted.has(first + index)
      : items.has(first + index) &&
        !literal(index) &&
        tasks.has(first + index) === (command === 'taskList'))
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
  const insert = [...selected, ...moved].join('\n')
  // A marker never changes what is shown: `- [ ] # Heading` would show its hash as text.
  const next = text.slice(0, block.start) + insert + text.slice(block.end + replaced)
  // A new empty task shows its box as text until its text is typed, so that box is left out here.
  const made = command === 'taskList' && !removing ? next.replace(EMPTY_TASK, '$1') : next
  // Nor does it change code, whose every space and tab counts, or HTML.
  const same = literalValues(markdownNodes(next)) === literalValues(nodes)
  if (!same || shownText(made) !== shownText(text)) {
    return edit(start, start, '', start, end)
  }
  const caret = start === end ? caretInLines(text, start, block.start, selected) : null
  const selectionEnd = caret ?? block.start + selected.join('\n').length
  return edit(block.start, block.end + replaced, insert, caret ?? block.start, selectionEnd)
}

// A task with nothing after its box, inside any quotes.
const EMPTY_TASK = /^([ \t]*(?:>[ \t]?)*[ \t]*)(?:[-*+]|\d{1,9}[.)])[ \t]+\[[ xX]\][ \t]*$/gm
