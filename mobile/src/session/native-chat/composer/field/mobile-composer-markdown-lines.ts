import MarkdownIt from 'markdown-it'
import cjkFriendly from 'markdown-it-cjk-friendly'
import { createRawMarkdownCodeSpanScanner } from '#shared/markdown/markdown-code-span-runs'
import { literalDelimiter } from '#shared/markdown/markdown-literal-delimiter'
import {
  fencedLines,
  parseListItem
} from '#shared/native-chat/input/composer/native-chat-markdown-lines'
import { mobileMarkdownCodeLines } from '../../../../components/markdown/parsing/mobile-markdown-code-lines'

// Keep escape markup and entities at their source widths. No HTML is generated.
const inline = new MarkdownIt()
  .use(cjkFriendly)
  .disable(['text_join', 'autolink', 'entity', 'image'])
const MAX_DRAFT_LENGTH = 100_000
const MAX_INLINE_LENGTH = 5_000
const MAX_DELIMITERS = 200
// ProseMirror checks paragraph decorations against the document. Keep pasted logs cheap.
const LINE_STYLE_BUDGET = 200_000

type Run = { from: number; to: number; className: string }
type Line = { className: string; runs: Run[] }
export const MARKDOWN_PILL = '\uFFFC'
const MARKER = 'mc-md-marker'

function inlineRuns(source: string, start: number): Run[] {
  if (
    source.length > MAX_INLINE_LENGTH ||
    !/[[*_~`]/.test(source) ||
    (source.match(/[[\]*_~`]/g)?.length ?? 0) > MAX_DELIMITERS
  ) {
    return []
  }
  // Mask wildcards and filename delimiters without shifting the rest of the line.
  const text = source.replace(/[*_~]+/g, (marker, pos) =>
    literalDelimiter(source, pos, pos + marker.length) ? 'x'.repeat(marker.length) : marker
  )
  const runs: Run[] = []
  const active: string[] = []
  let code: ReturnType<typeof createRawMarkdownCodeSpanScanner> | undefined
  let pos = 0
  const take = (to: number, className: string) => {
    if (className && to > pos) {
      runs.push({ from: start + pos, to: start + to, className })
    }
    pos = to
  }
  for (const token of inline.parseInline(text, {})[0].children ?? []) {
    const raw = token.markup || token.content
    // Unsupported syntax must never hide unrelated source characters.
    if (!text.startsWith(raw, pos)) {
      return []
    }
    if (token.type === 'code_inline') {
      code ??= createRawMarkdownCodeSpanScanner(text)
      const end = code.findSpanEnd(pos)
      if (!end) {
        return []
      }
      take(pos + raw.length, MARKER)
      take(end - raw.length, 'mc-md-code')
      take(end, MARKER)
    } else if (token.type === 'link_open') {
      if (text[pos] !== '[' || text[pos - 1] === '!') {
        return []
      }
      take(pos + 1, MARKER)
      active.push('mc-md-link')
    } else if (token.type === 'link_close') {
      const dest = inline.helpers.parseLinkDestination(text, pos + 2, text.length)
      if (!text.startsWith('](', pos) || !dest.ok || text[dest.pos] !== ')') {
        return []
      }
      take(pos + 1, MARKER)
      take(dest.pos + 1, 'mc-md-url')
      active.pop()
    } else if (token.nesting) {
      take(pos + raw.length, MARKER)
      if (token.nesting === 1) {
        active.push('mc-md-' + token.tag)
      } else {
        active.pop()
      }
    } else {
      take(pos + raw.length, active.join(' '))
    }
  }
  return pos === text.length ? runs : []
}

function proseLine(source: string, quote: number): Line {
  const runs: Run[] = []
  let className = quote ? 'mc-md-quote' : ''
  if (quote) {
    runs.push({ from: 0, to: quote, className: quote === source.length ? 'mc-md-blank' : MARKER })
  }
  const text = source.slice(quote)
  const heading = /^ {0,3}(#{1,6})[ \t]+(?=\S)/.exec(text)
  const item = parseListItem(text)
  let start = quote
  if (heading) {
    className += ' mc-md-h' + Math.min(3, heading[1].length)
    start += heading[0].length
    runs.push({ from: quote, to: start, className: MARKER })
  } else if (item) {
    start += item.contentStart
    const from = quote + item.indent.length
    const to = quote + text.slice(0, item.contentStart).trimEnd().length
    const marker = item.task
      ? /[xX]\]$/.test(source.slice(from, to))
        ? 'checked'
        : 'task'
      : item.ordered
        ? 'number'
        : 'bullet'
    runs.push({ from, to, className: 'mc-md-' + marker })
  }
  runs.push(...inlineRuns(source.slice(start), start))
  return { className: className.trim(), runs }
}

/** Line-local source offsets work both in editor paragraphs and in the dictation overlay. */
export function draftMarkdown(text: string, previous = new Map<string, Line>()) {
  const lines = new Map<number, Line>()
  const cache = new Map<string, Line>()
  if (text.length > MAX_DRAFT_LENGTH || !/[*_~`>#[]|^[ \t]*(?:[-+]|\d{1,9}[.)])[ \t]/m.test(text)) {
    return { lines, cache }
  }
  // Let the block parser decide how quotes and lists nest around a fence.
  const nestedCode =
    /^ {0,3}>/m.test(text) && /`{3}|~{3}/.test(text) ? mobileMarkdownCodeLines(text) : null
  for (const { line, index, block, closes } of fencedLines(text)) {
    const source = line.text
    let style: Line
    if (block) {
      const fence = block.open === line || closes
      style = { className: fence ? 'mc-md-block mc-md-fence' : 'mc-md-block', runs: [] }
    } else {
      const quote = /^ {0,3}>[ \t]?/.exec(source)?.[0].length ?? 0
      if (quote && nestedCode?.has(index)) {
        style = {
          className: 'mc-md-quote mc-md-block',
          runs: [{ from: 0, to: quote, className: MARKER }]
        }
      } else {
        style = cache.get(source) ?? previous.get(source) ?? proseLine(source, quote)
        cache.set(source, style)
      }
    }
    if (style.className || style.runs.length) {
      lines.set(index, style)
    }
    if (lines.size * (index + 1) > LINE_STYLE_BUDGET) {
      lines.clear()
      cache.clear()
      break
    }
  }
  return { lines, cache }
}
