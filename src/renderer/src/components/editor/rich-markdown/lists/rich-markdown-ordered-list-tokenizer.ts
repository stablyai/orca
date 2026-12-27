import type { MarkdownLexerConfiguration, MarkdownToken } from '@tiptap/core'
import { dedentOrderedItemBlock } from './rich-markdown-ordered-item-dedent'
import {
  interruptsLazyContinuation,
  isListBlockContentLine,
  listCodeFence,
  matchOrderedListItem,
  ORDERED_LIST_MARKER_PATTERN
} from './rich-markdown-ordered-list-lines'

type OrderedItem = { indent: number; number: number; contentLines: string[]; raw: string }

const orderedListStart = new RegExp(`^\\s*(?:${ORDERED_LIST_MARKER_PATTERN})[.)]\\s`)

/** Splitting all remaining source for every list is quadratic in large files. A list always stops
 *  at an unindented, non-item line that interrupts a paragraph or follows a blank line, so cut there.
 *  An unindented quote stops it too, unless an item follows directly: the quote would absorb that item. */
function boundOrderedListSource(src: string): string {
  let lineStart = src.indexOf('\n') + 1
  // Per item: a blank line anywhere in the item ends lazy continuation.
  let sawBlankLine = false
  let quoteStart = 0
  while (lineStart > 0 && lineStart < src.length) {
    const lineEnd = src.indexOf('\n', lineStart)
    const line = src.slice(lineStart, lineEnd === -1 ? undefined : lineEnd)
    if (matchOrderedListItem(line)) {
      sawBlankLine = false
      quoteStart = 0
    } else if (line.trim() === '') {
      if (quoteStart > 0) {
        break
      }
      sawBlankLine = true
    } else if (!/^\s/.test(line) && (sawBlankLine || interruptsLazyContinuation(line))) {
      // Exclude the newline too: a trailing empty line would join the list's raw source.
      return src.slice(0, (quoteStart || lineStart) - 1)
    } else if (line.startsWith('>')) {
      quoteStart ||= lineStart
    }
    if (lineEnd === -1) {
      break
    }
    lineStart = lineEnd + 1
  }
  return quoteStart > 0 ? src.slice(0, quoteStart - 1) : src
}

/** Every line of a bounded source is an item or belongs to the item above it. */
function collectOrderedItems(source: string): OrderedItem[] {
  const items: { indent: number; number: number; contentLines: string[]; lines: string[] }[] = []
  for (const line of source.split('\n')) {
    const match = matchOrderedListItem(line)
    if (match) {
      const { indent, number, prefix, content } = match
      // A fence on the marker line is block content at its own column.
      const contentLines = listCodeFence.test(content)
        ? ['', prefix.replace(/[^\t]/g, ' ') + content]
        : [content]
      items.push({ indent, number, contentLines, lines: [line] })
      continue
    }
    const item = items.at(-1)
    item?.lines.push(line)
    item?.contentLines.push(line.trim() === '' ? '' : line)
  }
  return items.map(({ lines, ...item }) => ({ ...item, raw: lines.join('\n') }))
}

function tokenizeItemContent(
  contentLines: string[],
  lexer: MarkdownLexerConfiguration
): MarkdownToken[] {
  const blockStart = contentLines.findIndex(
    (line, index) => line.trim() === '' || (index > 0 && isListBlockContentLine(line))
  )
  const paragraphEnd = blockStart === -1 ? contentLines.length : blockStart
  const text = contentLines
    .slice(0, paragraphEnd)
    .map((line) => line.replace(/^[ \t]+/, ''))
    .join('\n')
    .trim()
  const blocks = dedentOrderedItemBlock(contentLines.slice(paragraphEnd))
  return [
    ...(text ? [{ type: 'paragraph', raw: text, tokens: lexer.inlineTokens(text) }] : []),
    ...(blocks ? lexer.blockTokens(blocks) : [])
  ]
}

function buildOrderedListToken(
  items: OrderedItem[],
  lexer: MarkdownLexerConfiguration
): MarkdownToken {
  const [{ indent: baseIndent, number: start }] = items
  const tokens: MarkdownToken[] = []
  let index = 0
  while (index < items.length) {
    const item = items[index]
    // Shallower items stay siblings, as in right-aligned numbers (ueberdosis/tiptap#8445).
    let next = index + 1
    while (next < items.length && items[next].indent > baseIndent) {
      next += 1
    }
    const itemTokens = tokenizeItemContent(item.contentLines, lexer)
    if (next > index + 1) {
      itemTokens.push(buildOrderedListToken(items.slice(index + 1, next), lexer))
    }
    tokens.push({ type: 'list_item', raw: item.raw, tokens: itemTokens })
    index = next
  }
  return {
    type: 'list',
    ordered: true,
    start,
    items: tokens,
    raw: items.map((item) => item.raw).join('\n')
  }
}

/** Upstream's tokenizer (@tiptap/extension-list, MIT), changed to keep right-aligned siblings, a
 *  start of 0 and the shape of nested blocks. */
export function tokenizeRichMarkdownOrderedList(
  src: string,
  lexer: MarkdownLexerConfiguration
): MarkdownToken | undefined {
  // Most calls are prose, so check the marker before reading the first line.
  if (!orderedListStart.test(src)) {
    return undefined
  }
  const firstLineEnd = src.indexOf('\n')
  if (!matchOrderedListItem(firstLineEnd === -1 ? src : src.slice(0, firstLineEnd))) {
    return undefined
  }
  return buildOrderedListToken(collectOrderedItems(boundOrderedListSource(src)), lexer)
}
