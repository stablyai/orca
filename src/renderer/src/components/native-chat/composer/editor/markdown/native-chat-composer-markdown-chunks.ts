import type { Nodes, Root } from 'mdast'
import {
  htmlOpening,
  LONE_TAG
} from '../../../../../../../shared/native-chat/input/composer/native-chat-markdown-html'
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
  /** A code chunk's fence closes relative to this column: the text of the list item holding it. */
  fenceColumn?: number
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
  // An HTML block that the next blank line ends, such as one opened by `<div>`.
  let htmlToBlank = false
  // The column the text of the list item holding the open HTML starts at; HTML ends with the item.
  let htmlColumn = 0
  // Fences opened inside HTML, which the line reader still counts as open after the HTML ends.
  const ignored = new Set<FencedBlock>()
  for (const { line, index, block: fenced, closes } of fencedLines(text)) {
    const blank = line.text.trim() === ''
    htmlToBlank = htmlToBlank && !blank
    if (!blank && columns(leadingSpace(line.text)) < htmlColumn) {
      html = null
      htmlToBlank = false
    }
    htmlColumn = html || htmlToBlank ? htmlColumn : 0
    // Inside an open HTML block a fence is HTML text too.
    if (fenced && (html || htmlToBlank) && !code) {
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
        open = {
          kind: 'code',
          line: index,
          from: line.start,
          to: line.end,
          fenceColumn: block.container
        }
        code = block
        html = null
      }
      open!.to = line.end
      if (closes) {
        yield open!
        open = null
        code = null
      }
    } else if (blank && !html) {
      if (open) {
        yield open
      }
      open = null
    } else {
      // HTML may open a list item's text, after its marker.
      const content = line.text.replace(LIST_MARKERS, '')
      // A lone tag opens HTML only where no paragraph runs on: at a chunk's start, or as a new
      // list item's text.
      const starts = !open || content !== line.text
      if (open) {
        open.to = line.end
      } else {
        open = { kind: 'markdown', line: index, from: line.start, to: line.end }
      }
      const wasOpen = html || htmlToBlank
      htmlToBlank ||=
        !html && (htmlOpening(content)?.[1] === null || (starts && LONE_TAG.test(content)))
      html = html ? (html.test(line.text) ? null : html) : htmlBlockEnd(content)
      if (!wasOpen && (html || htmlToBlank)) {
        htmlColumn = columns(line.text.slice(0, line.text.length - content.length))
      }
    }
  }
  if (open) {
    yield open
  }
}

// A region longer than this is not parsed for its lists; its indented chunks read as top level.
const MAX_REGION = 20_000
// Enough for every list region of a long message; each holds only its items' places.
const MAX_CACHED_REGIONS = 8_192

/** A list item's place in its region, and the column its text starts at; null in a quote. */
type ItemSpan = { from: number; to: number; content: number | null }

// Regions by their text: typing in one chunk leaves the regions of the chunks above it alone.
const regionItems = new Map<string, ItemSpan[]>()

function itemsOf(region: string, parse: (source: string) => Root): ItemSpan[] {
  const cached = regionItems.get(region)
  if (cached) {
    return cached
  }
  const items: ItemSpan[] = []
  const visit = (node: Nodes): void => {
    const from = node.position?.start.offset
    const to = node.position?.end.offset
    if (node.type === 'listItem' && from !== undefined && to !== undefined) {
      // Only list markers may stand before the item on its line; a quote's `>` is not one.
      const line = lineAt(region, from)
      const before = region.slice(line.start, from)
      const marked = /^(?:[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)*[ \t]*$/.test(before)
      const item = marked ? parseListItem(' '.repeat(columns(before)) + region.slice(from)) : null
      items.push({ from, to, content: item?.contentColumn ?? null })
    }
    if ('children' in node) {
      node.children.forEach(visit)
    }
  }
  visit(parse(region))
  if (regionItems.size >= MAX_CACHED_REGIONS) {
    regionItems.clear()
  }
  regionItems.set(region, items)
  return items
}

/** Whether a chunk starts at the margin, where no list item above can hold it. */
export function atMargin(text: string, chunk: MarkdownChunk): boolean {
  return leadingSpace(lineAt(text, chunk.from).text) === ''
}

/** The text column of the innermost list item that holds an indented chunk, as the parser reads
 *  the text from `from`, the start of the last chunk at the margin; 0 when no item does. */
export function itemContent(
  text: string,
  from: number,
  chunk: MarkdownChunk,
  parse: (source: string) => Root
): number {
  const first = lineAt(text, chunk.from)
  if (first.end - from > MAX_REGION) {
    return 0
  }
  const offset = chunk.from - from
  const holding = itemsOf(text.slice(from, first.end), parse).filter(
    (item) => item.from < offset && offset <= item.to
  )
  const innermost = holding.reduce<ItemSpan | null>(
    (inner, item) => (inner && inner.from > item.from ? inner : item),
    null
  )
  return innermost?.content ?? 0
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
  const closed = lines.length > 1 && closesFence(lines.at(-1)!, fence, chunk.fenceColumn)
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
