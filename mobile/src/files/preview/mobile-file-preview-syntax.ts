import {
  MAX_FILE_HIGHLIGHT_CHARS,
  resolveMobileSyntaxLanguage,
  type MobileHighlightedDiffLine,
  type MobileSyntaxSegment,
  type MobileSyntaxTokenKind
} from '../session-documents/mobile-file-syntax'
import { detectMobileFileLanguage } from '../session-documents/mobile-file-language'
import {
  MAX_MOBILE_CODE_LINE_COLUMNS,
  MAX_MOBILE_CODE_LINE_DISPLAY_CHARS,
  mobileCodeLinePrefixBudget
} from '../session-documents/mobile-code-line-display'
import { editorTextOfFileText } from './mobile-file-preview-line-endings'
import {
  buildBlockHighlightSpanIndex,
  MAX_SINGLE_LINE_HIGHLIGHT_CHARS,
  PREVIEW_HIGHLIGHT_BLOCK_LINES,
  setPreviewLru,
  WHOLE_DOC_HIGHLIGHT_BUDGET,
  type HighlightSpanIndex
} from './mobile-file-preview-highlight-blocks'
import type { MobileDiffLine } from '../../source-control/review/diff-state/mobile-diff-lines'

export type MobileFilePreviewDocument = {
  readonly lineCount: number
  readonly blockCount: number
  readonly maxColumns: number
  readonly hasLongLines: boolean
  readonly highlightable: boolean
  getLine(index: number): MobileHighlightedDiffLine<MobileDiffLine>
  isBlockHighlighted(blockIndex: number): boolean
  /** `alone`: only this block, for the first paint; otherwise the start of the file is coloured in one go. */
  highlightBlock(blockIndex: number, alone?: boolean): boolean
}

const MAX_WHOLE_DOC_HIGHLIGHT_LINES = 2_500
// Larger than a 7-viewport VirtualizedList window so scroll re-renders hit the LRU cache instead of thrashing.
const PREVIEW_LINE_CACHE_LIMIT = 1_024
// Bounded block span cache (~8,192 lines) so scrolling across large files stays bounded in memory.
const PREVIEW_BLOCK_SPAN_CACHE_LIMIT = 128

const TOKEN_KINDS: readonly MobileSyntaxTokenKind[] = [
  'plain',
  'comment',
  'keyword',
  'string',
  'number',
  'type',
  'function',
  'variable',
  'meta',
  'tag'
]
const TOKEN_KIND_INDEX = new Map<MobileSyntaxTokenKind, number>(
  TOKEN_KINDS.map((kind, index) => [kind, index])
)

function indexPreviewText(text: string) {
  let lineCount = 1
  for (let pos = text.indexOf('\n'); pos !== -1; pos = text.indexOf('\n', pos + 1)) {
    lineCount += 1
  }
  const lineStarts = new Int32Array(lineCount)
  let maxColumns = 0
  let hasLongLines = false
  let prefixEndLine = 0
  let prefixOpen = true
  let lineStart = 0
  for (let lineIndex = 0; lineIndex < lineCount; lineIndex += 1) {
    lineStarts[lineIndex] = lineStart
    const nl = text.indexOf('\n', lineStart)
    const lineEnd = nl === -1 ? text.length : nl
    if (
      prefixOpen &&
      lineIndex < MAX_WHOLE_DOC_HIGHLIGHT_LINES &&
      lineEnd - lineStart <= MAX_SINGLE_LINE_HIGHLIGHT_CHARS &&
      lineEnd <= MAX_FILE_HIGHLIGHT_CHARS
    ) {
      prefixEndLine = lineIndex + 1
    } else {
      prefixOpen = false
    }
    if (lineEnd > lineStart) {
      const { end, columns } = mobileCodeLinePrefixBudget(
        text,
        MAX_MOBILE_CODE_LINE_DISPLAY_CHARS,
        MAX_MOBILE_CODE_LINE_COLUMNS,
        lineStart,
        lineEnd
      )
      if (end < lineEnd) {
        hasLongLines = true
      }
      if (columns > maxColumns) {
        maxColumns = columns
      }
    }
    lineStart = lineEnd + 1
  }
  return { lineStarts, maxColumns, hasLongLines, prefixEndLine }
}

function findSegmentIndex(starts: Int32Array, offset: number): number {
  let lo = 0
  let hi = starts.length - 2
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1
    if (starts[mid]! <= offset) {
      lo = mid
    } else {
      hi = mid - 1
    }
  }
  return lo
}

function segmentsForLineRange(
  text: string,
  lineStart: number,
  lineEnd: number,
  spans: HighlightSpanIndex | null
): MobileSyntaxSegment[] {
  if (lineStart >= lineEnd) {
    return [{ kind: 'plain', text: '' }]
  }
  if (!spans || lineEnd <= spans.startOffset || lineStart >= spans.endOffset) {
    return [{ kind: 'plain', text: text.slice(lineStart, lineEnd) }]
  }
  const highlightedEnd = Math.min(lineEnd, spans.endOffset)
  const segments: MobileSyntaxSegment[] = []
  let segIndex = findSegmentIndex(spans.starts, lineStart)
  const segCount = spans.kinds.length
  while (segIndex < segCount) {
    const segStart = spans.starts[segIndex]!
    if (segStart >= highlightedEnd) {
      break
    }
    const segEnd = spans.starts[segIndex + 1]!
    const sliceStart = Math.max(lineStart, segStart)
    const sliceEnd = Math.min(highlightedEnd, segEnd)
    if (sliceEnd > sliceStart) {
      const kind = TOKEN_KINDS[spans.kinds[segIndex]!] ?? 'plain'
      const sliceText = text.slice(sliceStart, sliceEnd)
      const previous = segments.at(-1)
      if (previous && previous.kind === kind) {
        previous.text += sliceText
      } else {
        segments.push({ kind, text: sliceText })
      }
    }
    segIndex += 1
  }
  if (lineEnd > spans.endOffset) {
    const tail = text.slice(spans.endOffset, lineEnd)
    const previous = segments.at(-1)
    if (previous && previous.kind === 'plain') {
      previous.text += tail
    } else {
      segments.push({ kind: 'plain', text: tail })
    }
  }
  return segments.length > 0 ? segments : [{ kind: 'plain', text: '' }]
}

/** Indexed file view for VirtualizedList: builds line offsets upfront and highlights line blocks asynchronously on demand. */
export function createMobileFilePreviewDocument(
  relativePath: string,
  content: string,
  preferredLanguage?: string
): MobileFilePreviewDocument {
  // Lines break at CRLF and lone CR too, as the editor and desktop show them.
  const text = content.includes('\r') ? editorTextOfFileText(content) : content
  const { lineStarts, maxColumns, hasLongLines, prefixEndLine } = indexPreviewText(text)
  const lineCount = lineStarts.length
  const blockCount = Math.ceil(lineCount / PREVIEW_HIGHLIGHT_BLOCK_LINES)
  // Defer lowlight grammar initialization until the first async highlight tick.
  let highlightableState =
    text.length > 0 && detectMobileFileLanguage(relativePath, preferredLanguage) !== 'plaintext'
  let wholeDocChecked = false
  let wholeDocCoveredEnd = -1
  let wholeDocSpans: HighlightSpanIndex | null = null
  let resolvedLanguage: string | undefined
  const blockSpans = new Map<number, HighlightSpanIndex | null>()
  const cache = new Map<number, MobileHighlightedDiffLine<MobileDiffLine>>()

  const endOffsetForLineCount = (count: number): number =>
    count < lineCount ? lineStarts[count]! - 1 : text.length
  const blockEndOffset = (blockIndex: number): number =>
    endOffsetForLineCount(Math.min(lineCount, (blockIndex + 1) * PREVIEW_HIGHLIGHT_BLOCK_LINES))

  // A block coloured alone near the start still waits for that start, which knows what it opens inside of.
  const isBlockHighlighted = (blockIndex: number): boolean =>
    (blockSpans.has(blockIndex) &&
      (wholeDocChecked || blockIndex * PREVIEW_HIGHLIGHT_BLOCK_LINES >= prefixEndLine)) ||
    (wholeDocChecked && blockEndOffset(blockIndex) <= wholeDocCoveredEnd)

  const highlightBlock = (blockIndex: number, alone = false): boolean => {
    if (
      !highlightableState ||
      blockIndex < 0 ||
      blockIndex >= blockCount ||
      isBlockHighlighted(blockIndex)
    ) {
      return false
    }
    if (resolvedLanguage === undefined) {
      resolvedLanguage = resolveMobileSyntaxLanguage(relativePath, preferredLanguage)
      if (resolvedLanguage === 'plaintext') {
        highlightableState = false
        return false
      }
    }
    const startLine = blockIndex * PREVIEW_HIGHLIGHT_BLOCK_LINES
    if (!alone && prefixEndLine > 0 && !wholeDocChecked && startLine < prefixEndLine) {
      wholeDocChecked = true
      wholeDocSpans = buildBlockHighlightSpanIndex(
        text,
        lineStarts,
        0,
        prefixEndLine,
        resolvedLanguage,
        TOKEN_KIND_INDEX,
        WHOLE_DOC_HIGHLIGHT_BUDGET
      )
      wholeDocCoveredEnd =
        wholeDocSpans !== null ? wholeDocSpans.endOffset : endOffsetForLineCount(prefixEndLine)
      if (wholeDocSpans === null) {
        return false
      }
      cache.clear()
      return true
    }
    const endLine = Math.min(lineCount, startLine + PREVIEW_HIGHLIGHT_BLOCK_LINES)
    const spans = buildBlockHighlightSpanIndex(
      text,
      lineStarts,
      startLine,
      endLine,
      resolvedLanguage,
      TOKEN_KIND_INDEX
    )
    setPreviewLru(blockSpans, blockIndex, spans, PREVIEW_BLOCK_SPAN_CACHE_LIMIT)
    if (spans === null) {
      return false
    }
    for (let line = startLine; line < endLine; line += 1) {
      cache.delete(line)
    }
    return true
  }

  const getLine = (index: number): MobileHighlightedDiffLine<MobileDiffLine> => {
    if (index < 0 || index >= lineCount) {
      return {
        kind: 'context',
        text: '',
        oldLineNumber: index + 1,
        newLineNumber: index + 1,
        segments: [{ kind: 'plain', text: '' }],
        highlighted: false
      }
    }
    const cached = cache.get(index)
    if (cached) {
      // Refresh LRU recency so active viewport rows stay pinned ahead of scrolled-out rows.
      cache.delete(index)
      cache.set(index, cached)
      return cached
    }
    const lineStart = lineStarts[index]!
    const lineEnd = index + 1 < lineCount ? lineStarts[index + 1]! - 1 : text.length
    const lineText = lineStart < lineEnd ? text.slice(lineStart, lineEnd) : ''
    const lineNumber = index + 1
    let spans: HighlightSpanIndex | null = null
    if (wholeDocSpans !== null && lineEnd <= wholeDocSpans.endOffset) {
      spans = wholeDocSpans
    } else {
      const blockIndex = Math.floor(index / PREVIEW_HIGHLIGHT_BLOCK_LINES)
      if (blockSpans.has(blockIndex)) {
        spans = blockSpans.get(blockIndex) ?? null
        if (blockSpans.size >= PREVIEW_BLOCK_SPAN_CACHE_LIMIT) {
          setPreviewLru(blockSpans, blockIndex, spans, PREVIEW_BLOCK_SPAN_CACHE_LIMIT)
        }
      }
    }
    const row: MobileHighlightedDiffLine<MobileDiffLine> = {
      kind: 'context',
      text: lineText,
      oldLineNumber: lineNumber,
      newLineNumber: lineNumber,
      segments:
        spans === null && lineText
          ? [{ kind: 'plain', text: lineText }]
          : segmentsForLineRange(text, lineStart, lineEnd, spans),
      highlighted: spans !== null
    }
    setPreviewLru(cache, index, row, PREVIEW_LINE_CACHE_LIMIT)
    return row
  }

  return {
    lineCount,
    blockCount,
    maxColumns,
    hasLongLines,
    get highlightable() {
      return highlightableState
    },
    getLine,
    isBlockHighlighted,
    highlightBlock
  }
}
