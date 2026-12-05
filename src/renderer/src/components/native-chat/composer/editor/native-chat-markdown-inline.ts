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
const LINK = /\[([^\]]*)\]\([^)]*\)/g
const PAIRED_MARKER = /(\*\*|~~)(.+?)\1/g
// A star beside a space opens or closes nothing, so "2 * 3 * 4" keeps its stars.
const ITALIC = /\*(?![\s*])(.+?)(?<![\s*])\*/g
// A code span's fence is the same run of backticks on both sides.
const CODE_SPAN = /(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/g
const HELD_CODE = /(\d+)/g

function runEnding(text: string, char: string): number {
  let count = 0
  for (let i = text.length - 1; i >= 0 && text[i] === char; i--) {
    count++
  }
  return count
}

function runStarting(text: string, char: string): number {
  let count = 0
  while (count < text.length && text[count] === char) {
    count++
  }
  return count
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
    carries(runStarting(text.slice(end), char), marker)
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

/** Emphasis cannot cross a block, so each selected line is styled on its own. */
function wrapLines(
  text: string,
  start: number,
  end: number,
  command: WrapCommand
): MarkdownFormatEdit {
  let at = start
  const lines = text
    .slice(start, end)
    .split('\n')
    .map((line) => {
      const atLineStart = at === 0 || text[at - 1] === '\n'
      at += line.length + 1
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
  return text.slice(start, end).includes('\n')
    ? wrapLines(text, start, end, command)
    : wrapOne(text, start, end, command)
}

/** Out of its fence, a pair of stars or tildes would format the code's text, so they are escaped. */
function literalText(code: string): string {
  const body = /^ .*[^ ].* $/.test(code) ? code.slice(1, -1) : code
  return body.search(ITALIC) !== -1 || /~~.+?~~/.test(body) ? body.replace(/[*~]/g, '\\$&') : body
}

export function clearInline(text: string): string {
  // Code is set aside first, so its characters are never read as markers.
  const code: string[] = []
  const held = text.replace(CODE_SPAN, (_span, _fence, body: string) => {
    code.push(literalText(body))
    return `${code.length - 1}`
  })
  return held
    .replace(LINK, '$1')
    .replace(PAIRED_MARKER, '$2')
    .replace(ITALIC, '$1')
    .replace(HELD_CODE, (_held, index) => code[Number(index)])
}
