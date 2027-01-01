import { type } from '../../theme/mobile-theme'

export type MobileFilePreviewLineColumn = {
  line: number
  column: number | null
}

// Every preview line is one row of type.codeDense: long lines scroll sideways instead of wrapping.
export const MOBILE_FILE_PREVIEW_LINE_HEIGHT: number = type.codeDense.lineHeight

export function normalizeMobileFilePreviewLineColumn(
  line: string | undefined,
  column: string | undefined
): MobileFilePreviewLineColumn | null {
  const normalizedLine = parsePositiveInteger(line)
  if (normalizedLine === null) {
    return null
  }
  return {
    line: normalizedLine,
    column: parsePositiveInteger(column)
  }
}

export function textOffsetForLineColumn(
  content: string,
  target: MobileFilePreviewLineColumn
): number {
  let lineStart = 0
  for (let currentLine = 1; currentLine < target.line; currentLine += 1) {
    const nextBreak = content.indexOf('\n', lineStart)
    if (nextBreak === -1) {
      return content.length
    }
    lineStart = nextBreak + 1
  }

  const lineEnd = content.indexOf('\n', lineStart)
  const cappedLineEnd = lineEnd === -1 ? content.length : lineEnd
  const columnOffset = Math.max(0, (target.column ?? 1) - 1)
  return Math.min(cappedLineEnd, lineStart + columnOffset)
}

/** A line of the file, and how far below the view's top it sits; null when it was out of sight. */
export type MobileFilePreviewPlace = { line: number; top: number | null }

/** The scroll that shows `place`, or the end of the file without one. A line with no top goes a third of the
 *  way down the viewport, where the diff screen puts its target too. */
export function previewStartOffset(
  place: MobileFilePreviewPlace | null,
  view: { topInset: number; viewportHeight: number; lineHeight: number; end: number }
): number {
  const end = Math.max(0, view.end)
  if (!place) {
    return end
  }
  const lineTop = (place.line - 1) * view.lineHeight
  const offset =
    place.top === null
      ? view.topInset + lineTop - TARGET_VIEW_POSITION * (view.viewportHeight - view.lineHeight)
      : lineTop - place.top
  return Math.min(Math.max(0, offset), end)
}

/** Where reading is: the linked line while it is in sight, else the first whole one. */
export function previewPlaceAt(
  offset: number,
  linkedLine: number | null,
  view: { height: number; lineHeight: number }
): MobileFilePreviewPlace {
  const topOf = (line: number) => (line - 1) * view.lineHeight - offset
  // Scroll positions are rounded, so a line at the very top can read a fraction past it.
  const line =
    linkedLine && topOf(linkedLine) > -1 && topOf(linkedLine) + view.lineHeight <= view.height
      ? linkedLine
      : Math.ceil((offset - 1) / view.lineHeight) + 1
  return { line, top: topOf(line) }
}

const TARGET_VIEW_POSITION = 0.3

function parsePositiveInteger(value: string | undefined): number | null {
  if (!value || !/^\d+$/.test(value)) {
    return null
  }
  const parsed = Number.parseInt(value, 10)
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null
}
