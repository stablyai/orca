import { htmlOpening } from '../../../../../../../shared/native-chat/input/composer/native-chat-markdown-html'
import {
  closesFence,
  columns,
  fencedLines,
  leadingSpace,
  lineAt,
  openingFence,
  parseListItem,
  type FencedBlock
} from '../../../../../../../shared/native-chat/input/composer/native-chat-markdown-lines'

type Range = { from: number; to: number }

/** A fenced block by line: the opening fence, its body, and the closing fence when there is one. */
export type CodeBlock = {
  open: number
  close: number | null
  /** The line's info string, which the language picker rewrites. */
  info: Range
  language: string
  body: Range
}

/** A blank-line separated block of the text, or one fenced code block. */
export type MarkdownChunk = {
  kind: 'markdown' | 'code'
  line: number
  from: number
  to: number
  /** The text column of the list item that holds the chunk after a blank line; 0 or absent when
   *  none does. An edit above can change it without touching the chunk. */
  context?: number
}

const LIST_MARKERS = /^(?:[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)+/

/** What ends the HTML block a line opens, when the block runs on through blank lines past that
 *  line: comments, processing instructions, declarations, CDATA, and script, pre, style and
 *  textarea elements. */
function htmlBlockEnd(line: string): RegExp | null {
  const closes = htmlOpening(line)?.[1]
  return closes && !closes.test(line) ? closes : null
}

/** Blank-line separated blocks, with every fenced code block as its own chunk. An HTML block that
 *  runs on through blank lines stays one chunk, so what it holds is never read as Markdown. */
export function* markdownChunks(text: string): Generator<MarkdownChunk> {
  let open: MarkdownChunk | null = null
  let code: FencedBlock | null = null
  let html: RegExp | null = null
  // Fences opened inside HTML, which the line reader still counts as open after the HTML ends.
  const ignored = new Set<FencedBlock>()
  for (const { line, index, block: fenced, closes } of fencedLines(text)) {
    // Inside an open HTML block a fence is HTML text too.
    if (fenced && html && !code) {
      ignored.add(fenced)
    }
    const block = fenced && !ignored.has(fenced) ? fenced : null
    // A list item's code block ends with the item, closed or not.
    if (code && block !== code) {
      yield open!
      open = null
      code = null
    }
    if (block) {
      if (block !== code) {
        if (open) {
          yield open
        }
        open = { kind: 'code', line: index, from: line.start, to: line.end }
        code = block
        html = null
      }
      open!.to = line.end
      if (closes) {
        yield open!
        open = null
        code = null
      }
    } else if (line.text.trim() === '' && !html) {
      if (open) {
        yield open
      }
      open = null
    } else {
      if (open) {
        open.to = line.end
      } else {
        open = { kind: 'markdown', line: index, from: line.start, to: line.end }
      }
      // HTML may open a list item's text, after its marker.
      const content = line.text.replace(LIST_MARKERS, '')
      html = html ? (html.test(line.text) ? null : html) : htmlBlockEnd(content)
    }
  }
  if (open) {
    yield open
  }
}

/** The text column a chunk's lines sit in when a list item above holds them after a blank line;
 *  0 outside a list. `items` gives the starts of the lines that open an item. */
export function itemContent(text: string, from: number, items: () => Set<number>): number {
  const least = columns(leadingSpace(lineAt(text, from).text))
  for (let at = from; least > 0 && at > 0;) {
    const line = lineAt(text, at - 1)
    at = line.start
    if (line.text.trim() === '' || columns(leadingSpace(line.text)) >= least) {
      continue
    }
    const item = items().has(line.start) ? parseListItem(line.text) : null
    return item && item.contentColumn <= least ? item.contentColumn : 0
  }
  return 0
}

/** A list item whose text starts at `content`, to stand above a chunk it holds; null when no
 *  single marker reaches that far. */
function itemAbove(content: number): string | null {
  if (content >= 2 && content <= 5) {
    return `-${' '.repeat(content - 1)}x\n\n`
  }
  // `0001.` is item 1: up to nine digits, then one space.
  return content <= 11 ? `${'1'.padStart(content - 2, '0')}. x\n\n` : null
}

/** What the parser reads for a Markdown chunk: its text, under a stand-in for the list item that
 *  holds it, so its indent is not read as code and a line that leaves the item leaves it. `lead`
 *  and `leadLines` measure the stand-in; `place` turns an offset after it into one in the text. */
export function chunkSource(
  text: string,
  chunk: MarkdownChunk
): { source: string; lead: number; leadLines: number; place: (offset: number) => number } {
  const source = text.slice(chunk.from, chunk.to)
  const content = chunk.context ?? 0
  const above = content === 0 ? '' : itemAbove(content)
  if (above !== null) {
    const lead = above.length
    return {
      source: above + source,
      lead,
      leadLines: above.split('\n').length - 1,
      place: (offset) => chunk.from + offset - lead
    }
  }
  return { ...dedented(source, chunk.from, content), lead: 0, leadLines: 0 }
}

/** The chunk without the item's indent, for an item too deep for a stand-in. */
function dedented(
  source: string,
  from: number,
  content: number
): { source: string; place: (offset: number) => number } {
  const lines = source.split('\n')
  const cut = lines.map((line) => {
    const space = leadingSpace(line)
    let length = 0
    while (length < space.length && columns(space.slice(0, length)) < content) {
      length++
    }
    return length
  })
  // Where each line starts in the whole text, and in the text without the item's indent.
  const starts: number[] = []
  const inner: number[] = []
  for (let index = 0, outer = from, at = 0; index < lines.length; index++) {
    starts.push(outer)
    inner.push(at)
    outer += lines[index].length + 1
    at += lines[index].length - cut[index] + 1
  }
  const place = (offset: number): number => {
    let index = inner.length - 1
    while (index > 0 && inner[index] > offset) {
      index--
    }
    return starts[index] + cut[index] + offset - inner[index]
  }
  return { source: lines.map((line, index) => line.slice(cut[index])).join('\n'), place }
}

/** A code chunk's fences, language and body. */
export function codeBlock(text: string, chunk: MarkdownChunk): CodeBlock {
  const lines = text.slice(chunk.from, chunk.to).split('\n')
  const first = lines[0]
  const fence = openingFence(first)!
  const infoStart = first.indexOf(fence.marker) + fence.marker.length
  const info = first.slice(infoStart)
  const closed = lines.length > 1 && closesFence(lines.at(-1)!, fence)
  const bodyFrom = chunk.from + first.length + 1
  return {
    open: chunk.line,
    close: closed ? chunk.line + lines.length - 1 : null,
    info: { from: chunk.from + infoStart, to: chunk.from + first.length },
    language: info.trim().split(/\s/)[0]?.toLowerCase() ?? '',
    body: {
      from: Math.min(bodyFrom, chunk.to),
      to: closed ? Math.max(bodyFrom, chunk.to - lines.at(-1)!.length - 1) : chunk.to
    }
  }
}
