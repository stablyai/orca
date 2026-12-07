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
import {
  linesOf,
  literalValues,
  MARKS,
  unmarkableLines,
  withoutEmptyTasks
} from './native-chat-markdown-literal-lines'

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
// checkbox or text is the parser's call, made before these are tried. A list marker alone at the
// line's end opens an empty item.
// A box with only spaces after it is the row Shift+Enter leaves under a task: a task to be typed.
const TASK_PREFIX = /^([ \t]*)(?:[-*+]|\d{1,9}[.)])[ \t]+\[[ xX]\](?:[ \t]+(?=[^ \t])|[ \t]*$)/
const EMPTY_ROW = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[[ xX]\][ \t]*$/
// A task whose text is on its own line: one whose text is below, `- [ ]\nnext`, keeps its box.
// A list item's marker with no box: before its text, or alone, for an empty item.
const ITEM_TEXT = /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]+(?=[^ \t])(?!\[[ xX]\](?:[ \t]|$))|[ \t]*$)/
const TEXT_AFTER_BOX = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[[ xX]\][ \t]+[^ \t]/
const LINE_PREFIX: Record<LinePrefixCommand, RegExp> = {
  bulletList: /^([ \t]*)[-*+](?:[ \t]+|$)/,
  numberedList: /^([ \t]*)\d{1,9}[.)](?:[ \t]+|$)/,
  taskList: TASK_PREFIX,
  quote: /^([ \t]*)>[ \t]?/
}

// A tenth digit makes a number text, not a list marker.
const ANY_LINE_PREFIX = /^([ \t]*)(?:(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$)|>[ \t]?)/

/** What the parser reads at a line's start: a task's marker and checkbox, an empty task row,
 *  another list or quote marker, or none, when what looks like one is text. */
type ParsedMarker = 'task' | 'row' | 'marker' | null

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
    // A task in a quote starts after the quote, which is the marker replaced here.
    const quoted = /^[ \t]*>/.test(line)
    const kind = quoted && parsedMarker(index) ? 'marker' : parsedMarker(index)
    const boxed =
      command !== 'taskList' && (kind === 'row' || (kind === 'task' && TEXT_AFTER_BOX.test(line)))
    const strip = boxed ? TASK_PREFIX : ANY_LINE_PREFIX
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
    // A quoted item of the kind asked for loses only its quote: `> - a` makes `- a`, not `- - a`.
    // A quoted item made a task keeps its marker and gains a box: `> - a` makes `- [ ] a`.
    const item =
      quoted && command === 'taskList'
        ? rest.replace(ITEM_TEXT, (head) => `${head.trimEnd()} [ ] `)
        : rest
    const unquoted = quoted && LINE_PREFIX[command].test(item)
    const marker = unquoted
      ? ''
      : command === 'numberedList'
        ? number(column)
        : (kind === 'task' || kind === 'row') && command === 'taskList'
          ? LINE_MARKERS.bulletList
          : LINE_MARKERS[command]
    const moved = nest.indent(column)
    // A task's checkbox is its text; only the bullet sets where nested items go.
    const width = unquoted
      ? (contentColumn(item) ?? 0)
      : command === 'numberedList'
        ? marker.length
        : LINE_MARKERS.bulletList.length
    nest.push({ indent: column, content: contentColumn(line), movedContent: moved + width })
    return `${' '.repeat(moved)}${marker}${unquoted ? item : rest}`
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
  // `- [x] ` with nothing after it parses as an item holding the text `[x]`, but it is the row a
  // task's Shift+Enter leaves: a task whose text is still to be typed.
  const tasks = taskLines(nodes)
  const rows = new Set(
    block.lines.flatMap((line, index) =>
      items.has(first + index) && !tasks.has(first + index) && EMPTY_ROW.test(line)
        ? [first + index]
        : []
    )
  )
  const taskish = (line: number): boolean => tasks.has(line) || rows.has(line)
  const parsedMarker = (index: number): ParsedMarker =>
    tasks.has(first + index)
      ? 'task'
      : rows.has(first + index)
        ? 'row'
        : items.has(first + index) || quoted.has(first + index)
          ? 'marker'
          : null
  const marked = (line: string, index: number): boolean =>
    pattern.test(line) &&
    (quote
      ? quoted.has(first + index)
      : items.has(first + index) &&
        !literal(index) &&
        taskish(first + index) === (command === 'taskList'))
  // An underlined heading goes into a quote whole: apart, its text and underline read otherwise.
  const last = first + block.lines.length - 1
  const cut = nodes.some(({ type, position }) => {
    const [top, bottom] = [position!.start.line - 1, position!.end.line - 1]
    return type === 'heading' && top < bottom && top <= last && bottom >= first
      ? top < first || bottom > last
      : false
  })
  if ((quote && cut) || (!quote && block.lines.every((_, index) => literal(index)))) {
    return edit(start, start, '', start, end)
  }
  const above = text.slice(0, block.start).split('\n').slice(0, -1)
  const below = block.end < text.length ? text.slice(block.end + 1).split('\n') : []
  // Blank lines between the marked ones, as in a loose list, stay blank either way.
  const removing =
    block.lines.some((line, index) => marked(line, index)) &&
    block.lines.every(
      (line, index) => marked(line, index) || (!quote && literal(index)) || line.trim() === ''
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
  // Nor does it change code, whose every space and tab counts, HTML, rules or headings.
  const after = markdownNodes(next)
  const same = literalValues(after, MARKS) === literalValues(nodes, MARKS)
  // A task outside the selection stays one: `- [x]` loses its task with the text line below it.
  const tasksAfter = taskLines(after)
  const kept = [...tasks].every((line) => (line >= first && line <= last) || tasksAfter.has(line))
  // An empty task shows its box as text until its text is typed, so both sides go without it.
  const shown = (source: string) => shownText(withoutEmptyTasks(source))
  if (!same || !kept || shown(next) !== shown(text)) {
    return edit(start, start, '', start, end)
  }
  const caret = start === end ? caretInLines(text, start, block.start, selected) : null
  const selectionEnd = caret ?? block.start + selected.join('\n').length
  return edit(block.start, block.end + replaced, insert, caret ?? block.start, selectionEnd)
}

/** The lines the parser starts a task on. */
const taskLines = (nodes: readonly Nodes[]): Set<number> =>
  new Set(
    nodes.flatMap((node) =>
      node.type === 'listItem' && node.checked != null ? [node.position!.start.line - 1] : []
    )
  )
