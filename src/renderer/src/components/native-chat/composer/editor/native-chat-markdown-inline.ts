import type { Nodes } from 'mdast'
import { markdownNodes, shownText } from './markdown/native-chat-composer-markdown-syntax'
import { edit, type MarkdownFormatEdit } from './native-chat-markdown-line-prefix'
import {
  codeText,
  fixedParts,
  inTable,
  keepBackslashes,
  linesOf,
  literalLines,
  literalValues,
  rulesBesides
} from './native-chat-markdown-literal-lines'
import {
  caretPlace,
  cellText,
  insideLine,
  pairTakesHold,
  type Range
} from './native-chat-markdown-places'
import { unwrapStyled } from './native-chat-markdown-unwrap'

export type WrapCommand = 'bold' | 'italic' | 'strike' | 'inlineCode'

const STYLE_NODES: Record<WrapCommand, Nodes['type']> = {
  bold: 'strong',
  italic: 'emphasis',
  strike: 'delete',
  inlineCode: 'inlineCode'
}

const WRAP_MARKERS: Record<WrapCommand, string> = {
  bold: '**',
  italic: '*',
  strike: '~~',
  inlineCode: '`'
}

/** Whether a node of the command's style starts within `opens` and ends within `closes`. */
function parsed(
  nodes: readonly Nodes[],
  command: WrapCommand,
  opens: Range,
  closes: Range
): boolean {
  return nodes.some(({ type, position }) => {
    const from = position!.start.offset!
    const to = position!.end.offset!
    return (
      type === STYLE_NODES[command] &&
      from >= opens[0] &&
      from <= opens[1] &&
      to >= closes[0] &&
      to <= closes[1]
    )
  })
}

function runEnding(text: string, char: string): number {
  let count = 0
  for (let i = text.length - 1; i >= 0 && text[i] === char; i--) {
    count++
  }
  let slashes = 0
  while (text[text.length - count - 1 - slashes] === '\\') {
    slashes++
  }
  // An odd run of backslashes makes the first marker after it literal text.
  return count > 0 && slashes % 2 === 1 ? count - 1 : count
}

function runStarting(text: string, char: string): number {
  let count = 0
  while (count < text.length && text[count] === char) {
    count++
  }
  return count
}

/** The run after `end`, less a first marker that a backslash before it makes literal. */
function runAfter(text: string, end: number, char: string): number {
  const count = runStarting(text.slice(end), char)
  const slashes = /\\*$/.exec(text.slice(0, end))![0].length
  return count > 0 && slashes % 2 === 1 ? count - 1 : count
}

// Three stars are bold and italic at once; any other run holds only its own style.
function carries(run: number, marker: string): boolean {
  if (marker === '*') {
    return run === 1 || run === 3
  }
  return marker === '**' ? run === 2 || run === 3 : run === marker.length
}

/** Removes the markers only where the parser reads them as the style, or the empty pair the last
 *  click made at a bare caret (`placeholder`); any other empty pair is text. */
function toggleWrap(
  text: string,
  start: number,
  end: number,
  command: WrapCommand,
  nodes: readonly Nodes[],
  placeholder = false
): MarkdownFormatEdit {
  const marker = WRAP_MARKERS[command]
  const size = marker.length
  const selected = text.slice(start, end)
  const char = marker[0]
  const before = runEnding(text.slice(0, start), char)
  const after = runAfter(text, end, char)
  if (
    carries(before, marker) &&
    carries(after, marker) &&
    (start === end
      ? placeholder
      : parsed(nodes, command, [start - before, start - size], [end + size, end + after]))
  ) {
    return edit(start - size, end + size, selected, start - size, end - size)
  }
  const leading = runStarting(selected, char)
  const trailing = runEnding(selected, char)
  if (
    selected.length >= size * 2 &&
    carries(leading, marker) &&
    carries(trailing, marker) &&
    parsed(nodes, command, [start, start + leading - size], [end - trailing + size, end])
  ) {
    const inner = selected.slice(size, selected.length - size)
    return edit(start, end, inner, start, start + inner.length)
  }
  return edit(start, end, `${marker}${selected}${marker}`, start + size, end + size)
}

/** Code holding backticks needs a longer fence, padded when the code starts or ends with one. */
function inlineCode(
  text: string,
  start: number,
  end: number,
  nodes: readonly Nodes[],
  placeholder = false
): MarkdownFormatEdit {
  const [selected, table] = [text.slice(start, end), inTable(nodes, start, end)]
  // The span the parser reads around the selection comes off with its own delimiter runs.
  const around = nodes.find(
    ({ type, position }) =>
      type === 'inlineCode' &&
      /^`+ ?$/.test(text.slice(position!.start.offset!, start)) &&
      /^ ?`+$/.test(text.slice(end, position!.end.offset!))
  )?.position
  if (around && start < end) {
    const from = around.start.offset!
    const plain = keepBackslashes(selected, table)
    return edit(from, around.end.offset!, plain, from, from + plain.length)
  }
  const code = codeText(selected, table)
  if (!selected.includes('`')) {
    return code === selected
      ? toggleWrap(text, start, end, 'inlineCode', nodes, placeholder)
      : edit(start, end, `\`${code}\``, start + 1, start + 1 + code.length)
  }
  const span = /^(`+)( ?)((?:(?!\1)[\s\S])*?)\2\1$/.exec(selected)
  if (span && parsed(nodes, 'inlineCode', [start, start], [end, end])) {
    const plain = keepBackslashes(span[3], table)
    return edit(start, end, plain, start, start + plain.length)
  }
  const longest = Math.max(...selected.match(/`+/g)!.map((run) => run.length))
  const pad = selected.startsWith('`') || selected.endsWith('`') ? ' ' : ''
  const open = `${'`'.repeat(longest + 1)}${pad}`
  const close = `${pad}${'`'.repeat(longest + 1)}`
  const at = start + open.length
  return edit(start, end, `${open}${code}${close}`, at, at + code.length)
}

function wrapOne(
  text: string,
  [start, end]: Range,
  command: WrapCommand,
  nodes: readonly Nodes[],
  placeholder = false
): MarkdownFormatEdit {
  return command === 'inlineCode'
    ? inlineCode(text, start, end, nodes, placeholder)
    : toggleWrap(text, start, end, command, nodes, placeholder)
}

/** Lines emphasis must not touch: the literal ones and a setext underline. */
function fixedLines(nodes: readonly Nodes[]): Set<number> {
  const lines = literalLines(nodes)
  for (const { type, position } of nodes) {
    if (type === 'heading' && position!.end.line > position!.start.line) {
      lines.add(position!.end.line - 1)
    }
  }
  return lines
}

/** Moves a range's edges out of any code span: a marker there would become part of the code. */
function outsideSpans(spans: readonly Nodes[], [from, to]: Range): Range {
  const around = (at: number) =>
    spans.find(({ position }) => position!.start.offset! < at && position!.end.offset! > at)
      ?.position
  return [around(from)?.end.offset ?? from, around(to)?.start.offset ?? to]
}

/**
 * The runs of the selection to style, each on its own since emphasis cannot cross a block: a
 * line's text past its markers, or a table row's cells.
 */
function styledRanges(
  text: string,
  start: number,
  end: number,
  command: WrapCommand,
  nodes: readonly Nodes[]
): Range[] {
  const fixed = fixedLines(nodes)
  const spans = nodes.filter(({ type }) => type === 'inlineCode')
  const cells = nodes.filter((node) => node.type === 'tableCell')
  const tables = linesOf(nodes.filter(({ type }) => type === 'table'))
  const lines = text.slice(start, end).split('\n')
  const first = text.slice(0, start).split('\n').length - 1
  let at = start
  return lines.flatMap((line, index) => {
    const open = at
    const close = open + line.length
    at = close + 1
    const number = first + index
    if (fixed.has(number)) {
      return []
    }
    const ranges: Range[] = tables.has(number)
      ? cells
          .filter((cell) => cell.position!.start.line - 1 === number)
          .map((cell): Range => {
            const [from, to] = cellText(text, cell)
            return [Math.max(open, from), Math.min(close, to)]
          })
      : [insideLine(text, open, close, nodes)]
    return ranges.flatMap((range): Range[] => {
      // The code button has to reach into a span to remove it; the other styles must not.
      const [from, to] =
        command === 'inlineCode' && lines.length === 1 ? range : outsideSpans(spans, range)
      const part = text.slice(from, Math.max(from, to))
      // A marker beside a space opens or closes nothing, so the outer spaces stay outside.
      const begin = from + part.length - part.trimStart().length
      return part.trim() ? [[begin, begin + part.trim().length]] : []
    })
  })
}

function applied(text: string, edits: readonly MarkdownFormatEdit[]): string {
  let next = ''
  let copied = 0
  for (const change of edits) {
    next += text.slice(copied, change.from) + change.insert
    copied = change.to
  }
  return next + text.slice(copied)
}

/** The wraps whose markers are read as the style, not left behind as literal characters. */
function takingHold(
  text: string,
  wraps: readonly MarkdownFormatEdit[],
  command: WrapCommand
): MarkdownFormatEdit[] {
  const nodes = markdownNodes(applied(text, wraps))
  let shift = 0
  return wraps.filter((wrap) => {
    const from = wrap.from + shift
    const open = wrap.selectionStart - wrap.from
    const inner = wrap.selectionEnd + shift
    shift += wrap.insert.length - (wrap.to - wrap.from)
    return parsed(nodes, command, [from - 2, from], [inner + open, inner + open + 2])
  })
}

/** Adds the inline style to the selection, or removes it when the selection already has it.
 *  `placeholder` marks the bare caret as inside the empty pair the previous click added. */
export function wrapEdit(
  text: string,
  start: number,
  end: number,
  command: WrapCommand,
  placeholder = false
): MarkdownFormatEdit {
  const nodes = markdownNodes(text)
  const unchanged = edit(start, start, '', start, end)
  if (start === end) {
    const inCode =
      fixedLines(nodes).has(text.slice(0, start).split('\n').length - 1) ||
      (command !== 'inlineCode' &&
        nodes.some(
          ({ type, position }) =>
            type === 'inlineCode' &&
            position!.start.offset! < start &&
            position!.end.offset! > start
        ))
    const at = inCode ? null : caretPlace(text, start, nodes)
    const pair = at === null ? unchanged : wrapOne(text, [at, at], command, nodes, placeholder)
    // Taking the empty pair off again needs no check; adding one must be read as the style.
    if (pair.from !== pair.to || pair.insert === '') {
      return pair
    }
    const open = pair.insert.slice(0, pair.selectionStart - pair.from)
    // Left empty, the pair must not take the text in: `~~~~` at a line's start opens a fence, and
    // `**` above `---` makes the rule an underline. A `****` rule of the pair alone goes once its
    // text is typed; one that takes in text around it, as a lone `*` does, stays.
    const after = markdownNodes(applied(text, [pair]))
    const rules = (list: readonly Nodes[]) => rulesBesides(list, pair.from, pair.insert.length)
    const kept = literalValues(after) === literalValues(nodes) && rules(after) === rules(nodes)
    const pairs = [open, pair.insert.slice(open.length)] as const
    return kept && pairTakesHold(text, pair.from, pairs, STYLE_NODES[command]) ? pair : unchanged
  }
  const unwrapped = command === 'inlineCode' ? null : unwrapStyled(text, start, end, command, nodes)
  if (unwrapped) {
    // `**- item**` unwrapped would be a list item and hide its dash; such a style stays.
    return shownText(applied(text, [unwrapped])) === shownText(text) ? unwrapped : unchanged
  }
  const toggles = styledRanges(text, start, end, command, nodes).map((range) =>
    wrapOne(text, range, command, nodes)
  )
  const wraps = toggles.filter((toggle) => toggle.insert.length > toggle.to - toggle.from)
  // A selection styled throughout loses the style; otherwise the rest of it gains it.
  const changes = wraps.length === 0 ? toggles : takingHold(text, wraps, command)
  if (changes.length === 0) {
    return unchanged
  }
  const next = applied(text, changes)
  // A style never changes what is shown; a code span does, by showing its markers, but taking one
  // off must not: `---` out of its span is a rule.
  // Nor may it cut a table cell's `\|` and break the row, or take `<div>` out of code into HTML.
  const shown = command !== 'inlineCode' || wraps.length === 0
  const broken = fixedParts(markdownNodes(next), shown) !== fixedParts(nodes, shown)
  if (broken || (shown && shownText(next) !== shownText(text))) {
    return unchanged
  }
  if (toggles.length === 1) {
    return changes[0]
  }
  const from = Math.min(start, changes[0].from)
  const to = Math.max(end, changes.at(-1)!.to)
  const insert = next.slice(from, next.length - (text.length - to))
  return edit(from, to, insert, from, from + insert.length)
}
