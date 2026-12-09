import type { MobileSyntaxSegment } from './mobile-file-syntax'

// Cap initial rendered line length and visual columns so minified or tab-heavy lines never allocate million-pixel layout boxes.
export const MAX_MOBILE_CODE_LINE_DISPLAY_CHARS = 4_000
export const MOBILE_CODE_LINE_EXPAND_STEP_CHARS = 16_000
// Bound cumulative expansion by both characters and visual columns so repeated taps cannot recreate million-pixel rows.
export const MAX_MOBILE_CODE_LINE_EXPANDED_CHARS = 64_000
export const MAX_MOBILE_CODE_LINE_COLUMNS = MAX_MOBILE_CODE_LINE_DISPLAY_CHARS
export const TRUNCATED_LINE_SUFFIX = '…'
export const EXPAND_LINE_BUTTON_WIDTH = 28
const TAB_COLUMNS = 8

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

export function mobileCodeLinePrefixBudget(
  text: string,
  maxChars: number,
  maxColumns = maxChars,
  start = 0,
  limit = text.length
): { end: number; columns: number } {
  const charCap = Math.min(limit, start + maxChars)
  let columns = 0
  let index = start
  while (index < charCap) {
    const code = text.charCodeAt(index)
    let nextColumns: number
    let step = 1
    if (code === 9) {
      nextColumns = (Math.floor(columns / TAB_COLUMNS) + 1) * TAB_COLUMNS
    } else {
      nextColumns = columns + 1
      if (code >= 0xd800 && code <= 0xdbff && index + 1 < limit) {
        const next = text.charCodeAt(index + 1)
        if (next >= 0xdc00 && next <= 0xdfff) {
          if (index + 2 > charCap) {
            break
          }
          step = 2
        }
      }
    }
    if (nextColumns > maxColumns) {
      break
    }
    columns = nextColumns
    index += step
  }
  return { end: index, columns }
}

export function clipMobileCodeLineSegments(
  text: string,
  segments: MobileSyntaxSegment[],
  maxChars = MAX_MOBILE_CODE_LINE_DISPLAY_CHARS,
  maxColumns = maxChars
): { segments: MobileSyntaxSegment[]; truncated: boolean } {
  if (text.length <= maxChars && text.length * TAB_COLUMNS <= maxColumns) {
    return { segments, truncated: false }
  }
  const { end } = mobileCodeLinePrefixBudget(text, maxChars, maxColumns)
  if (end >= text.length) {
    return { segments, truncated: false }
  }
  const clipped: MobileSyntaxSegment[] = []
  let remaining = end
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
  lines: readonly { text: string; oldLineNumber?: number; newLineNumber?: number }[]
): { digits: number; codeColumns: number; hasLongLines: boolean } {
  let digits = 1
  let codeColumns = 0
  let hasLongLines = false
  for (const line of lines) {
    digits = Math.max(digits, String(line.newLineNumber ?? line.oldLineNumber ?? '').length)
    const { end, columns } = mobileCodeLinePrefixBudget(
      line.text,
      MAX_MOBILE_CODE_LINE_DISPLAY_CHARS,
      MAX_MOBILE_CODE_LINE_COLUMNS
    )
    if (end < line.text.length) {
      hasLongLines = true
    }
    if (columns > codeColumns) {
      codeColumns = columns
    }
  }
  return { digits, codeColumns, hasLongLines }
}

export function computeExpandedCodeColumns(
  baseColumns: number,
  expandedLimits: ReadonlyMap<number, number> | null,
  getLineText: (index: number) => string | undefined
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
    const bounded = Math.min(limit, MAX_MOBILE_CODE_LINE_EXPANDED_CHARS)
    const { columns } = mobileCodeLinePrefixBudget(text, bounded, bounded)
    if (columns > maxCols) {
      maxCols = columns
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
