import {
  isTextBlock,
  type NativeChatBlock,
  type NativeChatMessage
} from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  appendNativeChatQuote,
  formatNativeChatQuote
} from '../../../../../../src/shared/native-chat/input/quotes/native-chat-quote-selection'
import { stripSentImagePromptMarkers } from '../../../../../../src/shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { nativeChatMessageCopyText } from '../../../../../../src/shared/native-chat/transcript/messages/native-chat-message-copy-text'
import { stripHiddenCharactersFromEdit } from '../../../../../../src/shared/text/prompt-hidden-characters'

export type MessageParagraphSpan = {
  index: number
  start: number
  end: number
  text: string
}

export type TextSelectionRange = {
  start: number
  end: number
}

export type MessageSourceLines = {
  /** Zero-based inclusive start line within the block's trimmed markdown source. */
  startLine: number
  /** Zero-based exclusive end line within the block's trimmed markdown source. */
  endLine: number
  /** UTF-16 character offset where the block's trimmed markdown source starts in the flattened message text. */
  blockStartOffset?: number
}

export type MobileNativeChatQuoteTarget = {
  /** Rendered text of the pressed block/paragraph when available (e.g. from DOM target). */
  pressedText?: string
  /** Zero-based message-relative leaf block index under the finger when available. */
  paragraphIndex?: number
  /** Normalized vertical position [0..1] inside the message bubble when block hit-testing is unavailable. */
  verticalRatio?: number
  /** Markdown parser source line range for the pressed block, when available. */
  sourceLines?: MessageSourceLines
}

export function isOwnUserMessage(message: Pick<NativeChatMessage, 'role' | 'from'>): boolean {
  return message.role === 'user' && !message.from
}

export function isMobileNativeChatQuotableMessage(
  message: Pick<NativeChatMessage, 'role' | 'from'>
): boolean {
  return message.role === 'assistant' || isOwnUserMessage(message)
}

export function canQuoteMobileNativeChatMessage({
  message,
  text,
  hasDraftEditor
}: {
  message: Pick<NativeChatMessage, 'role' | 'from'>
  text: string
  hasDraftEditor: boolean
}): boolean {
  return hasDraftEditor && isMobileNativeChatQuotableMessage(message) && text.trim().length > 0
}

type LineSlice = {
  start: number
  end: number
  content: string
  paragraphBreakAfter: boolean
}

function scanParserSourceLines(text: string): { start: number; end: number }[] {
  const lines: { start: number; end: number }[] = []
  let lineStart = 0
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\r' || ch === '\n') {
      const end = i
      if (ch === '\r' && text[i + 1] === '\n') {
        i += 2
      } else {
        i += 1
      }
      lines.push({ start: lineStart, end })
      lineStart = i
    } else {
      i += 1
    }
  }
  if (lineStart < text.length) {
    lines.push({ start: lineStart, end: text.length })
  }
  return lines
}

function scanLines(text: string): LineSlice[] {
  const lines: LineSlice[] = []
  let lineStart = 0
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\r' || ch === '\n' || ch === '\u2029') {
      const end = i
      const paragraphBreakAfter = ch === '\u2029'
      if (ch === '\r' && text[i + 1] === '\n') {
        i += 2
      } else {
        i += 1
      }
      lines.push({
        start: lineStart,
        end,
        content: text.slice(lineStart, end),
        paragraphBreakAfter
      })
      lineStart = i
    } else {
      i += 1
    }
  }
  if (lineStart < text.length) {
    lines.push({
      start: lineStart,
      end: text.length,
      content: text.slice(lineStart),
      paragraphBreakAfter: false
    })
  }
  return lines
}

function openingFenceOf(line: string): { marker: '`' | '~'; length: number } | null {
  const match = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
  if (!match) {
    return null
  }
  const fence = match[1]
  const marker = fence[0] === '~' ? '~' : '`'
  // Backtick info strings cannot contain backticks in CommonMark.
  if (marker === '`' && line.slice(match[0].length).includes('`')) {
    return null
  }
  return { marker, length: fence.length }
}

function isClosingFence(line: string, fence: { marker: '`' | '~'; length: number }): boolean {
  const trimmed = line.trimEnd()
  const match = /^\s{0,3}(`{3,}|~{3,})$/.exec(trimmed)
  return Boolean(match && match[1][0] === fence.marker && match[1].length >= fence.length)
}

function isAtxHeadingLine(line: string): boolean {
  return /^\s{0,3}#{1,6}(?:\s|$)/.test(line)
}

function trimmedSpan(
  text: string,
  rawStart: number,
  rawEnd: number
): { start: number; end: number } | null {
  let start = rawStart
  let end = rawEnd
  while (start < end && /\s/.test(text[start])) {
    start += 1
  }
  while (end > start && /\s/.test(text[end - 1])) {
    end -= 1
  }
  return start < end ? { start, end } : null
}

/** Splits a message into quotable paragraph spans, keeping blank lines inside fenced code blocks intact
 *  and separating fenced code and ATX headings from adjacent prose even without blank lines. */
export function splitMessageParagraphs(text: string): MessageParagraphSpan[] {
  const lines = scanLines(text)
  const spans: MessageParagraphSpan[] = []
  let activeStart: number | null = null
  let activeEnd = 0
  let fence: { marker: '`' | '~'; length: number } | null = null

  const flush = () => {
    if (activeStart === null) {
      return
    }
    const trimmed = trimmedSpan(text, activeStart, activeEnd)
    if (trimmed) {
      spans.push({
        index: spans.length,
        start: trimmed.start,
        end: trimmed.end,
        text: text.slice(trimmed.start, trimmed.end)
      })
    }
    activeStart = null
    activeEnd = 0
  }

  for (const line of lines) {
    const blank = line.content.trim().length === 0
    if (fence) {
      if (activeStart === null) {
        activeStart = line.start
      }
      activeEnd = line.end
      if (isClosingFence(line.content, fence)) {
        fence = null
        flush()
      }
      continue
    }
    if (blank) {
      flush()
      continue
    }
    const opened = openingFenceOf(line.content)
    if (opened) {
      flush()
      activeStart = line.start
      activeEnd = line.end
      fence = opened
      continue
    }
    if (isAtxHeadingLine(line.content)) {
      flush()
      activeStart = line.start
      activeEnd = line.end
      flush()
      continue
    }
    if (activeStart === null) {
      activeStart = line.start
    }
    activeEnd = line.end
    if (line.paragraphBreakAfter) {
      flush()
    }
  }
  flush()
  return spans
}

function normalizeForComparison(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase()
}

// Bounded quantifiers keep inline stripping strictly linear even on thousands of unmatched delimiters.
function stripInlineMarkdown(value: string): string {
  return value
    .replace(/!\[([^\]\n]{0,300})\]\([^)\n]{0,1000}\)/g, '$1')
    .replace(/\[([^\]\n]{1,300})\]\([^)\n]{0,1000}\)/g, '$1')
    .replace(/`([^`\n]{1,300})`/g, '$1')
    .replace(/(\*\*|__|~~)([^\n]{1,300}?)\1/g, '$2')
    .replace(/(^|[\s(])([*_])([^*_\n]{1,300})\2(?=$|[\s).,!?;:])/g, '$1$3')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+)/gm, '')
}

const TABLE_SEPARATOR_CELL = /^:?-{3,}:?$/

/** Linear-time GFM table separator check (avoids overlapping whitespace quantifiers). */
function isTableSeparatorRow(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes('|')) {
    return false
  }
  const inner = trimmed.replace(/^\|/, '').replace(/\|$/, '')
  const cells = inner.split('|')
  return cells.length > 0 && cells.every((cell) => TABLE_SEPARATOR_CELL.test(cell.trim()))
}

/** Normalizes a GFM pipe table into concatenated cell text so unmarked table DOM presses match it. */
function compactTableComparisonText(paragraph: string): string | null {
  const lines = paragraph.split(/\r\n|[\r\n]/)
  if (!lines.some(isTableSeparatorRow)) {
    return null
  }
  const cells = lines
    .filter((line) => !isTableSeparatorRow(line))
    .map((line) => stripInlineMarkdown(line).replace(/\|/g, ''))
    .join('')
  return cells.replace(/\s+/g, '').toLowerCase() || null
}

function paragraphExactlyMatchesPressedText(paragraph: string, pressedText: string): boolean {
  const needle = normalizeForComparison(pressedText)
  if (!needle) {
    return false
  }
  if (normalizeForComparison(paragraph) === needle) {
    return true
  }
  if (normalizeForComparison(stripInlineMarkdown(paragraph)) === needle) {
    return true
  }
  const compactTable = compactTableComparisonText(paragraph)
  return compactTable !== null && compactTable === needle.replace(/\s+/g, '')
}

function paragraphMatchesPressedText(paragraph: string, pressedText: string): boolean {
  const needle = normalizeForComparison(pressedText)
  if (!needle) {
    return false
  }
  const raw = normalizeForComparison(paragraph)
  if (raw === needle || raw.includes(needle) || needle.includes(raw)) {
    return true
  }
  const stripped = normalizeForComparison(stripInlineMarkdown(paragraph))
  if (stripped === needle || stripped.includes(needle) || needle.includes(stripped)) {
    return true
  }
  const compactTable = compactTableComparisonText(paragraph)
  if (compactTable === null) {
    return false
  }
  const compactNeedle = needle.replace(/\s+/g, '')
  return (
    compactTable === compactNeedle ||
    compactTable.includes(compactNeedle) ||
    compactNeedle.includes(compactTable)
  )
}

function closestSpanToIndex(
  matches: readonly MessageParagraphSpan[],
  preferredIndex?: number
): MessageParagraphSpan {
  if (preferredIndex === undefined || matches.length <= 1) {
    return matches[0]
  }
  let best = matches[0]
  let bestDistance = Math.abs(best.index - preferredIndex)
  for (let i = 1; i < matches.length; i += 1) {
    const distance = Math.abs(matches[i].index - preferredIndex)
    if (distance < bestDistance) {
      best = matches[i]
      bestDistance = distance
    }
  }
  return best
}

function resolveSourceLinesSelection(
  text: string,
  sourceLines: MessageSourceLines
): TextSelectionRange | null {
  const { startLine, endLine } = sourceLines
  const blockOffset = sourceLines.blockStartOffset ?? 0
  if (
    !Number.isInteger(startLine) ||
    !Number.isInteger(endLine) ||
    startLine < 0 ||
    endLine <= startLine ||
    !Number.isInteger(blockOffset) ||
    blockOffset < 0 ||
    blockOffset >= text.length
  ) {
    return null
  }
  // Match markdown-it's CR/LF line boundaries so U+2029 never shifts token.map line indices.
  const lines = scanParserSourceLines(text.slice(blockOffset))
  if (startLine >= lines.length) {
    return null
  }
  const clampedEnd = Math.min(endLine, lines.length)
  const rawStart = blockOffset + lines[startLine].start
  const rawEnd = blockOffset + lines[clampedEnd - 1].end
  const trimmed = trimmedSpan(text, rawStart, rawEnd)
  return trimmed ? { start: trimmed.start, end: trimmed.end } : null
}

function paragraphWeight(paragraph: MessageParagraphSpan): number {
  const lines = paragraph.text.split(/\r\n|[\r\n]/).reduce((sum, line) => {
    return sum + Math.max(1, Math.ceil(line.length / 40))
  }, 0)
  return lines + 1
}

function resolveByVerticalRatio(
  paragraphs: readonly MessageParagraphSpan[],
  verticalRatio: number
): MessageParagraphSpan {
  const clamped = Math.min(1, Math.max(0, verticalRatio))
  const weights = paragraphs.map(paragraphWeight)
  const total = weights.reduce((sum, weight) => sum + weight, 0)
  const target = clamped * total
  let seen = 0
  for (let i = 0; i < paragraphs.length; i += 1) {
    seen += weights[i]
    if (target <= seen || i === paragraphs.length - 1) {
      return paragraphs[i]
    }
  }
  return paragraphs[0]
}

/** Resolves the initial single-paragraph selection range for Select text, favoring the paragraph under the finger. */
export function resolveInitialParagraphSelection(
  text: string,
  target?: MobileNativeChatQuoteTarget | null
): TextSelectionRange | null {
  if (target?.sourceLines) {
    const bySource = resolveSourceLinesSelection(text, target.sourceLines)
    if (bySource) {
      return bySource
    }
  }
  const paragraphs = splitMessageParagraphs(text)
  if (paragraphs.length === 0) {
    return null
  }
  if (paragraphs.length === 1) {
    return { start: paragraphs[0].start, end: paragraphs[0].end }
  }
  const rawIndex = target?.paragraphIndex
  const validIndex =
    typeof rawIndex === 'number' && Number.isInteger(rawIndex) && rawIndex >= 0
      ? rawIndex
      : undefined
  const pressedText = target?.pressedText?.trim() || undefined

  if (validIndex !== undefined && validIndex < paragraphs.length) {
    const indexed = paragraphs[validIndex]
    if (!pressedText || paragraphExactlyMatchesPressedText(indexed.text, pressedText)) {
      return { start: indexed.start, end: indexed.end }
    }
  }
  if (pressedText) {
    const exactMatches = paragraphs.filter((span) =>
      paragraphExactlyMatchesPressedText(span.text, pressedText)
    )
    if (exactMatches.length > 0) {
      const matched = closestSpanToIndex(exactMatches, validIndex)
      return { start: matched.start, end: matched.end }
    }
    const partialMatches = paragraphs.filter((span) =>
      paragraphMatchesPressedText(span.text, pressedText)
    )
    if (partialMatches.length > 0) {
      const matched = closestSpanToIndex(partialMatches, validIndex)
      return { start: matched.start, end: matched.end }
    }
  }
  if (validIndex !== undefined) {
    const clamped = paragraphs[Math.min(validIndex, paragraphs.length - 1)]
    return { start: clamped.start, end: clamped.end }
  }
  if (typeof target?.verticalRatio === 'number' && Number.isFinite(target.verticalRatio)) {
    const matched = resolveByVerticalRatio(paragraphs, target.verticalRatio)
    return { start: matched.start, end: matched.end }
  }
  return { start: paragraphs[0].start, end: paragraphs[0].end }
}

/** Extracts the selected passage for a (possibly widened or reversed) character range. */
export function extractSelectionPassage(text: string, range: TextSelectionRange): string | null {
  const low = Math.max(0, Math.min(text.length, Math.min(range.start, range.end)))
  const high = Math.max(0, Math.min(text.length, Math.max(range.start, range.end)))
  if (low >= high) {
    return null
  }
  const slice = text.slice(low, high).trim()
  return slice.length > 0 ? slice : null
}

function trimEdgeBlankLines(text: string): string {
  const lines = scanParserSourceLines(text)
  let first = 0
  while (first < lines.length && text.slice(lines[first].start, lines[first].end).trim() === '') {
    first += 1
  }
  let last = lines.length - 1
  while (last >= first && text.slice(lines[last].start, lines[last].end).trim() === '') {
    last -= 1
  }
  return first > last ? '' : text.slice(lines[first].start, lines[last].end)
}

/** Computes each drawn text block's starting offset in `nativeChatMessageCopyText(message)`.
 *  Returns `undefined` when marker removal or other normalization alters a block's text so source-line
 *  targeting falls back cleanly to pressed text while untouched later blocks keep exact offsets. */
export function userTextBlockOffsets(
  message: Pick<NativeChatMessage, 'role' | 'blocks'>,
  drawnBlocks: readonly NativeChatBlock[]
): (number | undefined)[] {
  const copyText = nativeChatMessageCopyText(message)
  const imageCount =
    message.role === 'user'
      ? message.blocks.filter((block) => block.type === 'image-ref').length
      : 0
  let cursor = 0
  let seenCopyBlock = false
  return drawnBlocks.map((block) => {
    if (!isTextBlock(block) || !/\S/.test(block.text)) {
      return undefined
    }
    const stripped =
      imageCount > 0 ? stripSentImagePromptMarkers(block.text, imageCount) : block.text
    const copyBlockText = stripped === block.text ? block.text : trimEdgeBlankLines(stripped)
    if (!copyBlockText.trim()) {
      return undefined
    }
    const start = cursor + (seenCopyBlock ? 2 : 0)
    cursor = start + copyBlockText.length
    seenCopyBlock = true
    if (
      copyBlockText !== block.text ||
      copyText.slice(start, start + block.text.length) !== block.text
    ) {
      return undefined
    }
    return start
  })
}

/** Appends a formatted quote after the current draft while stripping hidden prompt characters. */
export function applyMobileNativeChatQuoteToDraft(draft: string, passage: string): string {
  if (passage.trim().length === 0) {
    return draft
  }
  return stripHiddenCharactersFromEdit(
    draft,
    appendNativeChatQuote(draft, formatNativeChatQuote(passage))
  ).text
}
