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

/** Emphasis cannot cross a block, so each selected line is styled on its own. */
function wrapLines(
  text: string,
  start: number,
  end: number,
  command: WrapCommand,
  code: ReadonlySet<number>
): MarkdownFormatEdit {
  let at = start
  const first = text.slice(0, start).split('\n').length - 1
  const lines = text
    .slice(start, end)
    .split('\n')
    .map((line, index) => {
      const atLineStart = at === 0 || text[at - 1] === '\n'
      at += line.length + 1
      // Lines of code stay as they are.
      if (code.has(first + index)) {
        return { lead: line, body: '', tail: '' }
      }
      const lead = (atLineStart ? LINE_LEAD : /^\s*/).exec(line)![0]
      const body = line.slice(lead.length).trimEnd()
      return { lead, body, tail: line.slice(lead.length + body.length) }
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
  const blocks = nodes.filter(({ type }) => type === 'code')
  const selected = text.slice(start, end)
  if (selected.includes('\n')) {
    // A code span running over lines is as literal as a block.
    const spans = nodes.filter(
      ({ type, position }) => type === 'inlineCode' && position!.start.line < position!.end.line
    )
    return wrapLines(text, start, end, command, linesOf([...blocks, ...spans]))
  }
  // Code takes no emphasis, and what looks like a marker there must not be removed.
  const inSpan =
    command !== 'inlineCode' &&
    nodes.some(
      ({ type, position }) =>
        type === 'inlineCode' && position!.start.offset! < start && position!.end.offset! > end
    )
  if (inSpan || linesOf(blocks).has(text.slice(0, start).split('\n').length - 1)) {
    return edit(start, start, '', start, end)
  }
  // A marker beside a space opens or closes nothing, so the outer spaces stay outside.
  const from = start + selected.length - selected.trimStart().length
  return wrapOne(text, from, from + selected.trim().length, command)
}
