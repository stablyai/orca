import type { MobileSyntaxSegment } from './mobile-file-syntax'
import { terminalDisplayWidth } from '../../../../src/shared/terminal/display-width/terminal-display-width'

// Cap initial rendered line length and visual columns so minified or tab-heavy lines never allocate million-pixel layout boxes.
export const MAX_MOBILE_CODE_LINE_DISPLAY_CHARS = 4_000
export const MOBILE_CODE_LINE_EXPAND_STEP_CHARS = 16_000
// Bound cumulative expansion by both characters and visual columns so repeated taps cannot recreate million-pixel rows.
export const MAX_MOBILE_CODE_LINE_EXPANDED_CHARS = 64_000
export const MAX_MOBILE_CODE_LINE_COLUMNS = MAX_MOBILE_CODE_LINE_DISPLAY_CHARS
export const TRUNCATED_LINE_SUFFIX = '…'
export const EXPAND_LINE_BUTTON_WIDTH = 28
const TAB_COLUMNS = 8
const ZERO_WIDTH_JOINER = 0x200d
const EMOJI_PRESENTATION_SELECTOR = 0xfe0f
// Combining marks start here; every character before it draws in one column.
const FIRST_VARIABLE_WIDTH_CODE = 0x300
// Kept per character: the shared width check is too slow to repeat across a large non-Latin file.
const glyphColumnsByCode = new Map<number, number>()

function glyphColumns(code: number): number {
  let columns = glyphColumnsByCode.get(code)
  if (columns === undefined) {
    columns = terminalDisplayWidth(String.fromCodePoint(code))
    glyphColumnsByCode.set(code, columns)
  }
  return columns
}

const nextTabStop = (columns: number): number =>
  (Math.floor(columns / TAB_COLUMNS) + 1) * TAB_COLUMNS

export function safeMobileLinePrefix(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text
  }
  const last = text.charCodeAt(maxChars - 1)
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? maxChars - 1 : maxChars)
}

/** `end` budgets one column per character; `columns` is a row width that holds that prefix. */
export function mobileCodeLinePrefixBudget(
  text: string,
  maxChars: number,
  maxColumns = maxChars,
  start = 0,
  limit = text.length
): { end: number; columns: number } {
  const charCap = Math.min(limit, start + maxChars)
  let budgetColumns = 0
  let columns = 0
  let joinsNext = false
  let lastAdvance = 0
  let index = start
  while (index < charCap) {
    const code = text.charCodeAt(index)
    const nextColumns = code === 9 ? nextTabStop(budgetColumns) : budgetColumns + 1
    const isSurrogate =
      code >= 0xd800 &&
      code <= 0xdbff &&
      index + 1 < limit &&
      text.charCodeAt(index + 1) >= 0xdc00 &&
      text.charCodeAt(index + 1) <= 0xdfff
    if (nextColumns > maxColumns || (isSurrogate && index + 2 > charCap)) {
      break
    }
    budgetColumns = nextColumns
    if (code < FIRST_VARIABLE_WIDTH_CODE) {
      columns = code === 9 ? nextTabStop(columns) : columns + 1
      joinsNext = false
      lastAdvance = 1
    } else if (code === EMOJI_PRESENTATION_SELECTOR) {
      // The selector draws a one-column symbol as a two-column emoji.
      columns += lastAdvance === 1 ? 1 : 0
      lastAdvance = 0
    } else if (code === ZERO_WIDTH_JOINER) {
      joinsNext = columns > 0
    } else {
      const advance = glyphColumns(isSurrogate ? text.codePointAt(index)! : code)
      if (advance > 0) {
        // Emoji join into one glyph; letters around a joiner still draw side by side.
        columns += joinsNext && advance === 2 ? 0 : advance
        joinsNext = false
        lastAdvance = advance
      }
    }
    index += isSurrogate ? 2 : 1
  }
  // Some scripts (Burmese, Malayalam) draw their marks wider than a terminal cell count says.
  return { end: index, columns: Math.max(budgetColumns, columns) }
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
    } else {
      const prefix = safeMobileLinePrefix(segment.text, remaining)
      if (prefix.length > 0) {
        clipped.push({ kind: segment.kind, text: prefix })
      }
      remaining = 0
    }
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
    hasLongLines ||= end < line.text.length
    codeColumns = Math.max(codeColumns, columns)
  }
  return { digits, codeColumns, hasLongLines }
}

export function computeExpandedCodeColumns(
  baseColumns: number,
  expandedLimits: ReadonlyMap<number, number> | null,
  getLineText: (index: number) => string | undefined
): number {
  let maxCols = baseColumns
  for (const [lineIndex, limit] of expandedLimits ?? []) {
    const text = getLineText(lineIndex)
    if (text) {
      const bounded = Math.min(limit, MAX_MOBILE_CODE_LINE_EXPANDED_CHARS)
      maxCols = Math.max(maxCols, mobileCodeLinePrefixBudget(text, bounded, bounded).columns)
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

export const createFixedLineItemLayout =
  (lineHeight: number) => (_data: unknown, index: number) => ({
    length: lineHeight,
    offset: index * lineHeight,
    index
  })
