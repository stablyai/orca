import type { MobileSyntaxSegment } from './mobile-file-syntax'

// Cap initial rendered line length so minified single-line bundles never allocate million-pixel text runs or layout boxes.
export const MAX_MOBILE_CODE_LINE_DISPLAY_CHARS = 4_000
export const MOBILE_CODE_LINE_EXPAND_STEP_CHARS = 16_000
// Bound cumulative expansion so repeated taps cannot recreate a million-pixel layout box in Chromium.
export const MAX_MOBILE_CODE_LINE_EXPANDED_CHARS = 64_000
// Matches MAX_MOBILE_CODE_LINE_DISPLAY_CHARS * 8-column tab stops so no clipped line can overflow its row frame.
export const MAX_MOBILE_CODE_LINE_COLUMNS = MAX_MOBILE_CODE_LINE_DISPLAY_CHARS * 8
export const TRUNCATED_LINE_SUFFIX = '…'
export const EXPAND_LINE_BUTTON_WIDTH = 28

export function safeMobileLinePrefix(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text
  }
  let end = maxChars
  const last = text.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) {
    end -= 1
  }
  return text.slice(0, end)
}

export function clipMobileCodeLineSegments(
  text: string,
  segments: MobileSyntaxSegment[],
  maxChars = MAX_MOBILE_CODE_LINE_DISPLAY_CHARS
): { segments: MobileSyntaxSegment[]; truncated: boolean } {
  if (text.length <= maxChars) {
    return { segments, truncated: false }
  }
  const clipped: MobileSyntaxSegment[] = []
  let remaining = maxChars
  for (let index = 0; index < segments.length && remaining > 0; index += 1) {
    const segment = segments[index]!
    if (segment.text.length <= remaining) {
      clipped.push(segment)
      remaining -= segment.text.length
      continue
    }
    const prefix = safeMobileLinePrefix(segment.text, remaining)
    if (prefix.length > 0) {
      clipped.push({ kind: segment.kind, text: prefix })
    }
    remaining = 0
  }
  return { segments: clipped, truncated: true }
}

// End prefix highlighting on a newline boundary when possible so a single line is not half-coloured.
export function trimSyntaxSegmentsToLineBoundary(
  code: string,
  segments: MobileSyntaxSegment[],
  endOffset: number
): number {
  const lineBreak = code.lastIndexOf('\n', endOffset - 1)
  if (lineBreak === -1 || lineBreak + 1 >= endOffset) {
    return endOffset
  }
  let remaining = endOffset - (lineBreak + 1)
  while (remaining > 0 && segments.length > 0) {
    const last = segments.at(-1)!
    if (last.text.length <= remaining) {
      remaining -= last.text.length
      segments.pop()
    } else {
      last.text = last.text.slice(0, last.text.length - remaining)
      remaining = 0
    }
  }
  return lineBreak + 1
}

export function measureMobileDiffLineMetrics(
  lines: readonly { text: string; oldLineNumber?: number; newLineNumber?: number }[],
  measureColumns: (text: string, maxColumns: number) => number
): { digits: number; codeColumns: number; hasLongLines: boolean } {
  let digits = 1
  let codeColumns = 0
  let hasLongLines = false
  for (const line of lines) {
    digits = Math.max(digits, String(line.newLineNumber ?? line.oldLineNumber ?? '').length)
    const clipped = line.text.length > MAX_MOBILE_CODE_LINE_DISPLAY_CHARS
    if (clipped) {
      hasLongLines = true
    }
    const displayText = clipped
      ? safeMobileLinePrefix(line.text, MAX_MOBILE_CODE_LINE_DISPLAY_CHARS)
      : line.text
    const cols = measureColumns(displayText, MAX_MOBILE_CODE_LINE_COLUMNS)
    if (cols > codeColumns) {
      codeColumns = cols
    }
  }
  return { digits, codeColumns, hasLongLines }
}

export function computeExpandedCodeColumns(
  baseColumns: number,
  expandedLimits: ReadonlyMap<number, number> | null,
  getLineText: (index: number) => string | undefined,
  measureColumns: (text: string, maxColumns: number) => number
): number {
  if (!expandedLimits || expandedLimits.size === 0) {
    return baseColumns
  }
  let maxCols = baseColumns
  for (const [lineIndex, limit] of expandedLimits) {
    const text = getLineText(lineIndex)
    if (!text) {
      continue
    }
    const cols = measureColumns(safeMobileLinePrefix(text, limit), limit * 8)
    if (cols > maxCols) {
      maxCols = cols
    }
  }
  return maxCols
}

export function nextExpandedLineLimits(
  current: ReadonlyMap<number, number> | undefined,
  lineIndex: number
): Map<number, number> {
  const next = new Map(current)
  const grown =
    (next.get(lineIndex) ?? MAX_MOBILE_CODE_LINE_DISPLAY_CHARS) + MOBILE_CODE_LINE_EXPAND_STEP_CHARS
  next.set(lineIndex, Math.min(grown, MAX_MOBILE_CODE_LINE_EXPANDED_CHARS))
  return next
}

export function createFixedLineItemLayout(lineHeight: number) {
  return (_data: unknown, index: number) => ({
    length: lineHeight,
    offset: index * lineHeight,
    index
  })
}
