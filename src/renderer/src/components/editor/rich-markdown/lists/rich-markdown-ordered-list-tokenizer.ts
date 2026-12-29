import type { MarkdownLexerConfiguration, MarkdownToken } from '@tiptap/core'
import {
  closesFence,
  cutColumns,
  dedentOrderedItemBlock,
  LIST_ITEM_MARKERS
} from './rich-markdown-ordered-item-dedent'
import {
  blockHtmlEnvelope,
  expandColumns,
  getItemContentIndent,
  interruptsLazyContinuation,
  isListBlockContentLine,
  listCodeFence,
  listThematicBreak,
  matchOrderedListItem,
  ORDERED_LIST_MARKER_PATTERN
} from './rich-markdown-ordered-list-lines'

/** An item's own lines, then the ordered list nested below them. */
type ItemSegment = { lineIndex: number; lines: string[]; nested: OrderedItem[] }

type OrderedItem = {
  indent: number
  number: number
  markerContentColumn: number
  /** Lowered when the item sits left of its parent's content, so its own blocks still reach it. */
  contentColumn: number
  segments: ItemSegment[]
  /** Text the next line may lazily continue; empty after a blank line, fence or nested list. */
  lastText: string
  bulletColumns: number[]
  fence: { marker: string; indent: number } | null
}

const orderedListStart = new RegExp(`^\\s*(?:${ORDERED_LIST_MARKER_PATTERN})[.)]\\s`)
const bulletMarker = /^([ \t]*[-+*])([ \t]+)/

function startsBlock(line: string): boolean {
  return isListBlockContentLine(line) || listThematicBreak.test(line.trimStart())
}

function isLazyContinuation(previousText: string, line: string): boolean {
  const paragraph = previousText.replace(/^[\s>]+/, '')
  return paragraph !== '' && !startsBlock(paragraph) && !startsBlock(line)
}

function appendLine(item: OrderedItem, line: string, lineIndex: number): void {
  const segment = item.segments.at(-1)
  if (segment?.nested.length === 0) {
    segment.lines.push(line)
  } else {
    item.segments.push({ lineIndex, lines: [line], nested: [] })
  }
}

/** Record the text after a line's marker as an open fence or as text that may continue. */
function openText(item: OrderedItem, text: string, column: number, containerColumn: number): void {
  const marker = column - containerColumn < 4 ? listCodeFence.exec(text)?.[1] : undefined
  item.fence = marker ? { marker, indent: column } : null
  item.lastText = marker ? '' : text
}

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

/** Give each line to the item whose content column it reaches. Items inside an open bullet stay
 *  text here: Marked's bullet tokenizer reads them. */
function collectOrderedItems(lines: string[]): OrderedItem[] {
  const rootItems: OrderedItem[] = []
  const open: { item: OrderedItem; siblings: OrderedItem[] }[] = []

  for (const [lineIndex, line] of lines.entries()) {
    let owner = open.at(-1)?.item
    if (owner && line.trim() === '') {
      owner.lastText = ''
      appendLine(owner, line, lineIndex)
      continue
    }
    const { width: indent, rest: text } = cutColumns(line)
    if (owner?.fence) {
      if (indent >= owner.fence.indent || !LIST_ITEM_MARKERS.test(line)) {
        if (indent - owner.fence.indent < 4 && closesFence(line, owner.fence.marker)) {
          owner.fence = null
        }
        appendLine(owner, line, lineIndex)
        continue
      }
      owner.fence = null
    }

    const match =
      indent >= (owner?.bulletColumns[0] ?? Infinity) ? null : matchOrderedListItem(line)
    if (match) {
      const { number, prefix, content } = match
      // Shallower items stay siblings, as in right-aligned numbers (ueberdosis/tiptap#8445).
      let frame = open.at(-1)
      while (frame && match.indent <= frame.siblings[0].indent) {
        // A shallower sibling can have children at the first sibling's column.
        if (
          frame.item.indent < frame.siblings[0].indent &&
          indent >= frame.item.markerContentColumn
        ) {
          break
        }
        open.pop()
        frame = open.at(-1)
      }
      const parent = frame?.item
      if (parent) {
        parent.bulletColumns = []
        parent.lastText = ''
      }
      const marker = prefix.trimEnd()
      const markerContentColumn = getItemContentIndent(marker, prefix.slice(marker.length))
      const shortfall = Math.max((parent?.markerContentColumn ?? 0) - indent, 0)
      const item: OrderedItem = {
        indent: match.indent,
        number,
        markerContentColumn,
        contentColumn: Math.max(markerContentColumn - shortfall, indent + 1),
        // A fence on the marker line is block content at its own column.
        segments: [
          {
            lineIndex,
            lines: listCodeFence.test(content)
              ? ['', prefix.replace(/[^\t]/g, ' ') + content]
              : [content],
            nested: []
          }
        ],
        lastText: '',
        bulletColumns: [],
        fence: null
      }
      openText(item, content, expandColumns(prefix), item.contentColumn)
      const siblings = parent?.segments.at(-1)?.nested ?? rootItems
      siblings.push(item)
      open.push({ item, siblings })
      continue
    }
    if (!owner) {
      continue
    }

    const innermostColumn = owner.bulletColumns.at(-1) ?? owner.contentColumn
    if (indent < innermostColumn && !isLazyContinuation(owner.lastText, line)) {
      while (open.length > 1 && indent < owner.contentColumn) {
        open.pop()
        owner = open.at(-1)?.item ?? owner
      }
      owner.bulletColumns = owner.bulletColumns.filter((column) => column <= indent)
    }
    const bullet = listThematicBreak.test(text) ? null : bulletMarker.exec(line)
    if (bullet) {
      owner.bulletColumns.push(getItemContentIndent(bullet[1], bullet[2]))
    }
    openText(
      owner,
      bullet ? line.slice(bullet[0].length) : text,
      bullet ? expandColumns(bullet[0]) : indent,
      owner.bulletColumns.at(-1) ?? owner.contentColumn
    )
    // Measured from an HTML line left of the item's text, the item's lines below it would be code.
    const isShallowHtml = indent < owner.contentColumn && blockHtmlEnvelope.test(text)
    appendLine(owner, isShallowHtml ? ' '.repeat(owner.contentColumn) + text : line, lineIndex)
  }
  return rootItems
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
  lines: string[],
  endLine: number,
  lexer: MarkdownLexerConfiguration
): MarkdownToken {
  const [{ number: start, segments }] = items
  return {
    type: 'list',
    ordered: true,
    start,
    items: items.map((item, index) => {
      const itemEnd = items[index + 1]?.segments[0].lineIndex ?? endLine
      return {
        type: 'list_item',
        raw: lines.slice(item.segments[0].lineIndex, itemEnd).join('\n'),
        tokens: item.segments.flatMap((segment, segmentIndex) => {
          const tokens =
            segmentIndex === 0
              ? tokenizeItemContent(segment.lines, lexer)
              : lexer.blockTokens(dedentOrderedItemBlock(segment.lines))
          if (segment.nested.length > 0) {
            const nestedEnd = item.segments[segmentIndex + 1]?.lineIndex ?? itemEnd
            tokens.push(buildOrderedListToken(segment.nested, lines, nestedEnd, lexer))
          }
          return tokens
        })
      }
    }),
    raw: lines.slice(segments[0].lineIndex, endLine).join('\n')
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
  const lines = boundOrderedListSource(src).split('\n')
  return buildOrderedListToken(collectOrderedItems(lines), lines, lines.length, lexer)
}
