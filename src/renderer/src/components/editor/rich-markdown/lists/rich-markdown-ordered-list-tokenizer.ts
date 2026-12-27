import type { MarkdownLexerConfiguration, MarkdownToken } from '@tiptap/core'
import { dedentOrderedItemBlock } from './rich-markdown-ordered-item-dedent'
import {
  interruptsLazyContinuation,
  isListBlockContentLine,
  listCodeFence,
  listThematicBreak,
  matchOrderedListItem,
  ORDERED_LIST_MARKER_PATTERN
} from './rich-markdown-ordered-list-lines'

type OrderedItemSegment =
  | { kind: 'lines'; lines: string[] }
  | { kind: 'list'; items: OrderedItem[] }

type OrderedItem = {
  indent: number
  contentColumn: number
  number: number
  markerLine: string
  fenceOnMarkerLine: boolean
  segments: OrderedItemSegment[]
  sawBlank: boolean
  inParagraph: boolean
  openBullets: number[]
  fence: { marker: string; indent: number } | null
}

const orderedListStart = new RegExp(`^\\s*(?:${ORDERED_LIST_MARKER_PATTERN})[.)]\\s`)
const orderedPrefix = new RegExp(`^([ \\t]*(?:${ORDERED_LIST_MARKER_PATTERN})[.)])([ \\t]*)`)
const bulletPrefix = /^([ \t]*[-+*])([ \t]+)/
const listItemMarkers = /^[ \t]*(?:[-+*]|\d+[.)])[ \t]+/
const fenceOpener = /^[ \t]*(`{3,}(?=[^`]*$)|~{3,})/

function columnWidth(text: string): number {
  let width = 0
  for (let i = 0; i < text.length; i += 1) {
    width += text[i] === '\t' ? 4 - (width % 4) : 1
  }
  return width
}

function lineIndent(line: string): number {
  let width = 0
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === ' ') {
      width += 1
    } else if (ch === '\t') {
      width += 4 - (width % 4)
    } else {
      break
    }
  }
  return width
}

// CommonMark: a marker followed by more than 4 spaces starts indented code at markerEnd + 1.
function contentColumnFromParts(markerPart: string, spacePart: string): number {
  const markerEnd = columnWidth(markerPart)
  const full = columnWidth(markerPart + spacePart)
  return full - markerEnd > 4 ? markerEnd + 1 : full
}

function matchBulletPrefix(
  line: string
): { contentColumn: number; rawContentColumn: number; markerEnd: number } | null {
  const match = bulletPrefix.exec(line)
  if (!match || listThematicBreak.test(line.trimStart())) {
    return null
  }
  return {
    contentColumn: contentColumnFromParts(match[1], match[2]),
    rawContentColumn: columnWidth(match[1] + match[2]),
    markerEnd: match[0].length
  }
}

function closesFence(line: string, marker: string): boolean {
  const text = line.trim()
  return text.length >= marker.length && text === marker[0].repeat(text.length)
}

// A paragraph line, including one inside one or more blockquotes, may be lazily continued.
function isParagraphLine(line: string): boolean {
  let rest = line.trimStart()
  while (rest.startsWith('>')) {
    rest = rest.slice(1).trimStart()
  }
  return rest !== '' && !isListBlockContentLine(rest) && !listThematicBreak.test(rest)
}

function pushLineToSegment(item: OrderedItem, line: string): void {
  const last = item.segments.at(-1)
  if (last?.kind === 'lines') {
    last.lines.push(line)
  } else {
    item.segments.push({ kind: 'lines', lines: [line] })
  }
}

function updateItemFence(item: OrderedItem, line: string, indent: number): boolean {
  if (!item.fence) {
    return false
  }
  if (listItemMarkers.test(line) && indent < item.fence.indent) {
    item.fence = null
    return false
  }
  if (indent - item.fence.indent < 4 && closesFence(line, item.fence.marker)) {
    item.fence = null
  }
  return true
}

function createOrderedItem(
  line: string,
  indent: number,
  prefix: string,
  number: number,
  content: string
): OrderedItem {
  const markerMatch = orderedPrefix.exec(prefix)
  const contentColumn = markerMatch
    ? contentColumnFromParts(markerMatch[1], markerMatch[2])
    : columnWidth(prefix)
  const rawContentColumn = columnWidth(prefix)
  const fenceOnMarkerLine = listCodeFence.test(content)
  const opener =
    fenceOnMarkerLine && rawContentColumn - contentColumn < 4
      ? fenceOpener.exec(content)?.[1]
      : undefined
  // A fence on the marker line is block content at its own column.
  const initialLines = fenceOnMarkerLine ? ['', prefix.replace(/[^\t]/g, ' ') + content] : [content]
  return {
    indent,
    contentColumn,
    number,
    markerLine: line,
    fenceOnMarkerLine,
    segments: [{ kind: 'lines', lines: initialLines }],
    sawBlank: false,
    inParagraph: !fenceOnMarkerLine && isParagraphLine(content),
    openBullets: [],
    fence: opener ? { marker: opener, indent: rawContentColumn } : null
  }
}

function appendContentLine(item: OrderedItem, line: string, indent: number): void {
  const trimmed = line.trimStart()
  const bullet = matchBulletPrefix(line)
  const isBlockStart = isListBlockContentLine(line) || listThematicBreak.test(trimmed)

  while (
    item.openBullets.length > 0 &&
    indent < item.openBullets.at(-1)! &&
    (bullet !== null || item.sawBlank || isBlockStart || !item.inParagraph)
  ) {
    item.openBullets.pop()
  }

  const containerColumn = item.openBullets.at(-1) ?? item.contentColumn
  if (bullet !== null) {
    item.openBullets.push(bullet.contentColumn)
  }
  const openerSource = bullet !== null ? line.slice(bullet.markerEnd) : line
  const openerIndent = bullet !== null ? bullet.rawContentColumn : indent
  const openerContainer = bullet !== null ? bullet.contentColumn : containerColumn
  const opener = fenceOpener.exec(openerSource)?.[1]
  if (opener && openerIndent - openerContainer < 4) {
    item.fence = { marker: opener, indent: openerIndent }
    item.inParagraph = false
  } else {
    item.inParagraph = isParagraphLine(openerSource)
  }

  item.sawBlank = false
  pushLineToSegment(item, line)
}

/** Splitting all remaining source for every list is quadratic in large files. A list always stops
 *  at an unindented, non-item line that interrupts a paragraph or follows a blank line, so cut there. */
function boundOrderedListSource(src: string): string {
  let lineStart = src.indexOf('\n') + 1
  // Per item: a blank line anywhere in the item ends lazy continuation.
  let sawBlankLine = false
  while (lineStart > 0 && lineStart < src.length) {
    const lineEnd = src.indexOf('\n', lineStart)
    const line = src.slice(lineStart, lineEnd === -1 ? undefined : lineEnd)
    if (matchOrderedListItem(line)) {
      sawBlankLine = false
    } else if (line.trim() === '') {
      sawBlankLine = true
    } else if (!/^\s/.test(line) && (sawBlankLine || interruptsLazyContinuation(line))) {
      // Exclude the newline too: a trailing empty line would join the list's raw source.
      return src.slice(0, lineStart - 1)
    }
    if (lineEnd === -1) {
      break
    }
    lineStart = lineEnd + 1
  }
  return src
}

/** Group lines by CommonMark indentation ownership, keeping ordered items inside open bullets. */
function collectOrderedItems(source: string): OrderedItem[] {
  const rootItems: OrderedItem[] = []
  const stack: { item: OrderedItem; listBase: number }[] = []

  for (const line of source.split('\n')) {
    const top = stack.at(-1)?.item
    if (line.trim() === '') {
      if (top) {
        if (!top.fence) {
          top.sawBlank = true
          top.inParagraph = false
        }
        pushLineToSegment(top, line)
      }
      continue
    }

    const indent = lineIndent(line)
    if (top?.fence && updateItemFence(top, line, indent)) {
      top.sawBlank = false
      top.inParagraph = false
      pushLineToSegment(top, line)
      continue
    }

    const match = matchOrderedListItem(line)
    const insideBullet =
      top !== undefined && top.openBullets.length > 0 && indent >= top.openBullets[0]

    if (match && !insideBullet) {
      // Match upstream's character indent for ordered sibling/nesting checks (mixed tabs/spaces, 2-space nesting).
      const newItem = createOrderedItem(
        line,
        match.indent,
        match.prefix,
        match.number,
        match.content
      )
      // Shallower items stay siblings at each list level, as in right-aligned numbers (ueberdosis/tiptap#8445).
      while (stack.length > 0 && match.indent <= stack.at(-1)!.listBase) {
        stack.pop()
      }
      const parentFrame = stack.at(-1)
      if (!parentFrame) {
        rootItems.push(newItem)
        stack.push({ item: newItem, listBase: rootItems[0].indent })
      } else {
        const parent = parentFrame.item
        parent.openBullets.length = 0
        parent.sawBlank = false
        parent.inParagraph = false
        const last = parent.segments.at(-1)
        if (last?.kind === 'list') {
          last.items.push(newItem)
          stack.push({ item: newItem, listBase: last.items[0].indent })
        } else {
          parent.segments.push({ kind: 'list', items: [newItem] })
          stack.push({ item: newItem, listBase: newItem.indent })
        }
      }
      continue
    }

    if (!top) {
      continue
    }

    const trimmed = line.trimStart()
    const isBlockStart = isListBlockContentLine(line) || listThematicBreak.test(trimmed)
    while (stack.length > 1) {
      const current = stack.at(-1)!.item
      if (indent >= current.contentColumn) {
        break
      }
      if (!current.sawBlank && current.inParagraph && !isBlockStart) {
        break
      }
      stack.pop()
    }
    appendContentLine(stack.at(-1)!.item, line, indent)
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
  lexer: MarkdownLexerConfiguration
): MarkdownToken {
  const [{ number: start }] = items
  const itemTokens: MarkdownToken[] = []
  const listRawParts: string[] = []
  for (const item of items) {
    const tokens: MarkdownToken[] = []
    const rawParts = [item.markerLine]
    const firstSkip = item.fenceOnMarkerLine ? 2 : 1
    for (let i = 0; i < item.segments.length; i += 1) {
      const segment = item.segments[i]
      if (segment.kind === 'lines') {
        const startLine = i === 0 ? firstSkip : 0
        for (let j = startLine; j < segment.lines.length; j += 1) {
          rawParts.push(segment.lines[j])
        }
        if (i === 0) {
          tokens.push(...tokenizeItemContent(segment.lines, lexer))
        } else {
          const blocks = dedentOrderedItemBlock(segment.lines)
          if (blocks) {
            tokens.push(...lexer.blockTokens(blocks))
          }
        }
      } else {
        const nestedList = buildOrderedListToken(segment.items, lexer)
        rawParts.push(nestedList.raw ?? '')
        tokens.push(nestedList)
      }
    }
    const raw = rawParts.join('\n')
    listRawParts.push(raw)
    itemTokens.push({ type: 'list_item', raw, tokens })
  }
  return {
    type: 'list',
    ordered: true,
    start,
    items: itemTokens,
    raw: listRawParts.join('\n')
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
