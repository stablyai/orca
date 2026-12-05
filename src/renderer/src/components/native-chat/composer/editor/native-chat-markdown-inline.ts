import type { Nodes } from 'mdast'
import { markdownNodes } from './markdown/native-chat-composer-markdown-syntax'
import { edit, type MarkdownFormatEdit } from './native-chat-markdown-line-prefix'

export type WrapCommand = 'bold' | 'italic' | 'strike' | 'inlineCode'

const WRAP_MARKERS: Record<WrapCommand, string> = {
  bold: '**',
  italic: '*',
  strike: '~~',
  inlineCode: '`'
}

// The list, heading and quote markers a line's inline style has to go after.
const LINE_LEAD = /^[ \t]*(?:(?:(?:[-*+]|\d{1,9}[.)]) (?:\[[ xX]\] )?|#{1,6} |>) *)*/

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

function toggleWrap(text: string, start: number, end: number, marker: string): MarkdownFormatEdit {
  const selected = text.slice(start, end)
  const char = marker[0]
  if (
    carries(runEnding(text.slice(0, start), char), marker) &&
    carries(runAfter(text, end, char), marker)
  ) {
    return edit(
      start - marker.length,
      end + marker.length,
      selected,
      start - marker.length,
      end - marker.length
    )
  }
  if (
    selected.length >= marker.length * 2 &&
    carries(runStarting(selected, char), marker) &&
    carries(runEnding(selected, char), marker)
  ) {
    const inner = selected.slice(marker.length, selected.length - marker.length)
    return edit(start, end, inner, start, start + inner.length)
  }
  return edit(
    start,
    end,
    `${marker}${selected}${marker}`,
    start + marker.length,
    end + marker.length
  )
}

/** Code holding backticks needs a longer fence, padded when the code starts or ends with one. */
function inlineCode(text: string, start: number, end: number): MarkdownFormatEdit {
  const selected = text.slice(start, end)
  if (!selected.includes('`')) {
    return toggleWrap(text, start, end, '`')
  }
  const span = /^(`+)( ?)((?:(?!\1)[\s\S])*?)\2\1$/.exec(selected)
  if (span) {
    return edit(start, end, span[3], start, start + span[3].length)
  }
  const longest = Math.max(...selected.match(/`+/g)!.map((run) => run.length))
  const pad = selected.startsWith('`') || selected.endsWith('`') ? ' ' : ''
  const open = `${'`'.repeat(longest + 1)}${pad}`
  const close = `${pad}${'`'.repeat(longest + 1)}`
  if (text.slice(0, start).endsWith(open) && text.slice(end).startsWith(close)) {
    const from = start - open.length
    return edit(from, end + close.length, selected, from, from + selected.length)
  }
  return edit(start, end, `${open}${selected}${close}`, start + open.length, end + open.length)
}

function wrapOne(
  text: string,
  start: number,
  end: number,
  command: WrapCommand
): MarkdownFormatEdit {
  return command === 'inlineCode'
    ? inlineCode(text, start, end)
    : toggleWrap(text, start, end, WRAP_MARKERS[command])
}

/** The numbers, from 0, of the lines the given nodes cover, a code block's fences included. */
function linesOf(nodes: readonly Nodes[]): Set<number> {
  const lines = new Set<number>()
  for (const { position } of nodes) {
    for (let line = position!.start.line; line <= position!.end.line; line++) {
      lines.add(line - 1)
    }
  }
  return lines
}

/** Moves a range's edges out of any code span: a marker there would become part of the code. */
function outsideSpans(spans: readonly Nodes[], from: number, to: number): [number, number] {
  const around = (at: number) =>
    spans.find(({ position }) => position!.start.offset! < at && position!.end.offset! > at)
      ?.position
  return [around(from)?.end.offset ?? from, around(to)?.start.offset ?? to]
}

/** Emphasis cannot cross a block, so each selected line is styled on its own. */
function wrapLines(
  text: string,
  start: number,
  end: number,
  command: WrapCommand,
  spans: readonly Nodes[],
  blockLines: ReadonlySet<number>
): MarkdownFormatEdit {
  let at = start
  const first = text.slice(0, start).split('\n').length - 1
  const lines = text
    .slice(start, end)
    .split('\n')
    .map((line, index) => {
      const open = at
      at += line.length + 1
      const [from, to] = outsideSpans(spans, open, open + line.length)
      // Lines of code stay as they are.
      if (blockLines.has(first + index) || from >= to) {
        return { lead: line, body: '', tail: '' }
      }
      const part = line.slice(from - open, to - open)
      const atLineStart = from === 0 || text[from - 1] === '\n'
      const lead = (atLineStart ? LINE_LEAD : /^\s*/).exec(part)![0]
      const body = part.slice(lead.length).trimEnd()
      return {
        lead: line.slice(0, from - open) + lead,
        body,
        tail: line.slice(from - open + lead.length + body.length)
      }
    })
  const toggled = (body: string): string => wrapOne(body, 0, body.length, command).insert
  const wrapped = (body: string): boolean => toggled(body).length < body.length
  const unwrap = lines.every(({ body }) => !body || wrapped(body))
  const next = lines
    .map(({ lead, body, tail }) => {
      const keep = !body || (!unwrap && wrapped(body))
      return `${lead}${keep ? body : toggled(body)}${tail}`
    })
    .join('\n')
  return edit(start, end, next, start, start + next.length)
}

/** Adds the inline style to the selection, or removes it when the selection already has it. */
export function wrapEdit(
  text: string,
  start: number,
  end: number,
  command: WrapCommand
): MarkdownFormatEdit {
  const nodes = markdownNodes(text)
  const blockLines = linesOf(nodes.filter(({ type }) => type === 'code'))
  const spans = nodes.filter(({ type }) => type === 'inlineCode')
  if (text.slice(start, end).includes('\n')) {
    return wrapLines(text, start, end, command, spans, blockLines)
  }
  // The code button has to reach into a span to remove it; the other styles must not.
  const [from, to] = command === 'inlineCode' ? [start, end] : outsideSpans(spans, start, end)
  const part = text.slice(from, to)
  const onlyCode = from > to || ((from !== start || to !== end) && !part.trim())
  if (onlyCode || blockLines.has(text.slice(0, start).split('\n').length - 1)) {
    return edit(start, start, '', start, end)
  }
  // A marker beside a space opens or closes nothing, so the outer spaces stay outside.
  const at = from + part.length - part.trimStart().length
  return wrapOne(text, at, at + part.trim().length, command)
}
