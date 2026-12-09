import {
  highlightMobileCode,
  MAX_FILE_HIGHLIGHT_CHARS,
  resolveMobileSyntaxLanguage,
  type MobileHighlightedDiffLine,
  type MobileSyntaxSegment,
  type MobileSyntaxTokenKind
} from '../session-documents/mobile-file-syntax'
import {
  MAX_MOBILE_CODE_LINE_COLUMNS,
  MAX_MOBILE_CODE_LINE_DISPLAY_CHARS
} from '../session-documents/mobile-code-line-display'
import { editorTextOfFileText } from './mobile-file-preview-line-endings'
import type { MobileDiffLine } from '../../source-control/review/diff-state/mobile-diff-lines'

export type MobileFilePreviewDocument = {
  readonly lineCount: number
  readonly maxColumns: number
  readonly hasLongLines: boolean
  getLine(index: number): MobileHighlightedDiffLine<MobileDiffLine>
}

// Match MobileDiffReviewLine's default tab-size so horizontal scroll widths stay identical.
const TAB_COLUMNS = 8
// Cap syntax lexing by line count as well as chars; dense blank lines ("x\n" + 48k "\n") stall lowlight ~775ms.
const MAX_PREVIEW_HIGHLIGHT_LINES = 2_500
// Larger than a 7-viewport VirtualizedList window so scroll re-renders hit the LRU cache instead of thrashing.
const PREVIEW_LINE_CACHE_LIMIT = 1_024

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

type HighlightSpanIndex = {
  readonly endOffset: number
  readonly starts: Int32Array
  readonly kinds: Uint8Array
}

function indexPreviewText(text: string): {
  readonly lineStarts: Int32Array
  readonly maxColumns: number
  readonly hasLongLines: boolean
} {
  const length = text.length
  let lineCount = 1
  for (let pos = text.indexOf('\n'); pos !== -1; pos = text.indexOf('\n', pos + 1)) {
    lineCount += 1
  }
  const lineStarts = new Int32Array(lineCount)
  lineStarts[0] = 0
  let lineIndex = 1
  let lineStart = 0
  let maxColumns = 0
  let columns = 0
  let hasLongLines = false
  const finishLine = (lineEnd: number) => {
    if (lineEnd - lineStart > MAX_MOBILE_CODE_LINE_DISPLAY_CHARS) {
      hasLongLines = true
    }
    const lineCols = Math.min(columns, MAX_MOBILE_CODE_LINE_COLUMNS)
    if (lineCols > maxColumns) {
      maxColumns = lineCols
    }
  }
  for (let i = 0; i < length; i += 1) {
    const code = text.charCodeAt(i)
    if (code === 10) {
      finishLine(i)
      columns = 0
      lineStart = i + 1
      lineStarts[lineIndex] = lineStart
      lineIndex += 1
    } else if (
      i - lineStart < MAX_MOBILE_CODE_LINE_DISPLAY_CHARS &&
      columns < MAX_MOBILE_CODE_LINE_COLUMNS
    ) {
      if (code === 9) {
        columns = (Math.floor(columns / TAB_COLUMNS) + 1) * TAB_COLUMNS
      } else {
        columns += 1
        // Match `for..of` code-point counting for surrogate pairs.
        if (code >= 0xd800 && code <= 0xdbff && i + 1 < length) {
          const next = text.charCodeAt(i + 1)
          if (next >= 0xdc00 && next <= 0xdfff) {
            i += 1
          }
        }
      }
    }
  }
  finishLine(length)
  return { lineStarts, maxColumns, hasLongLines }
}

function buildHighlightSpanIndex(
  relativePath: string,
  text: string,
  lineStarts: Int32Array
): HighlightSpanIndex | null {
  if (text.length === 0) {
    return null
  }
  try {
    const language = resolveMobileSyntaxLanguage(relativePath)
    if (language === 'plaintext') {
      return null
    }
    const charLimit =
      text.length <= MAX_FILE_HIGHLIGHT_CHARS
        ? text.length
        : (() => {
            const nl = text.lastIndexOf('\n', MAX_FILE_HIGHLIGHT_CHARS)
            return nl > 0 ? nl + 1 : MAX_FILE_HIGHLIGHT_CHARS
          })()
    const lineLimit =
      lineStarts.length > MAX_PREVIEW_HIGHLIGHT_LINES
        ? lineStarts[MAX_PREVIEW_HIGHLIGHT_LINES]!
        : text.length
    const endOffset = Math.min(charLimit, lineLimit)
    if (endOffset <= 0) {
      return null
    }
    const prefix = endOffset === text.length ? text : text.slice(0, endOffset)
    if (!/\S/.test(prefix)) {
      return null
    }
    const result = highlightMobileCode(prefix, language)
    if (!result.highlighted || result.segments.length === 0) {
      return null
    }
    const count = result.segments.length
    const starts = new Int32Array(count + 1)
    const kinds = new Uint8Array(count)
    let offset = 0
    for (let i = 0; i < count; i += 1) {
      const segment = result.segments[i]!
      starts[i] = offset
      kinds[i] = TOKEN_KIND_INDEX.get(segment.kind) ?? 0
      offset += segment.text.length
    }
    starts[count] = offset
    if (offset !== endOffset) {
      return null
    }
    return { endOffset, starts, kinds }
  } catch {
    return null
  }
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
  if (!spans || lineStart >= spans.endOffset) {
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

/** Indexed file view for VirtualizedList: records line starts once and builds row/segment objects only on demand. */
export function createMobileFilePreviewDocument(
  relativePath: string,
  content: string
): MobileFilePreviewDocument {
  // Lines break at CRLF and lone CR too, as the editor and desktop show them.
  const text = content.includes('\r') ? editorTextOfFileText(content) : content
  const { lineStarts, maxColumns, hasLongLines } = indexPreviewText(text)
  const spans = buildHighlightSpanIndex(relativePath, text, lineStarts)
  const lineCount = lineStarts.length
  const cache = new Map<number, MobileHighlightedDiffLine<MobileDiffLine>>()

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
    const row: MobileHighlightedDiffLine<MobileDiffLine> = {
      kind: 'context',
      text: lineText,
      oldLineNumber: lineNumber,
      newLineNumber: lineNumber,
      segments: segmentsForLineRange(text, lineStart, lineEnd, spans),
      highlighted: false
    }
    if (cache.size >= PREVIEW_LINE_CACHE_LIMIT) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) {
        cache.delete(oldest)
      }
    }
    cache.set(index, row)
    return row
  }

  return { lineCount, maxColumns, hasLongLines, getLine }
}

/** The file as numbered lines for the diff renderer, highlighted as one document so block comments keep their colour. */
export function buildMobileFilePreviewLines(
  relativePath: string,
  content: string
): MobileHighlightedDiffLine<MobileDiffLine>[] {
  const document = createMobileFilePreviewDocument(relativePath, content)
  return Array.from({ length: document.lineCount }, (_unused, index) => document.getLine(index))
}
