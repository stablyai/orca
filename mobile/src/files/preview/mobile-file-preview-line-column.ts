export type MobileFilePreviewLineColumn = {
  line: number
  column: number | null
}

// Every preview line is one row of type.codeDense: long lines scroll sideways instead of wrapping.
export const MOBILE_FILE_PREVIEW_LINE_HEIGHT = 18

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

/** Puts a line a third of the way down the viewport, where the diff screen puts its target too. */
export function scrollOffsetForPreviewLine(
  line: number,
  {
    topInset,
    viewportHeight,
    lineHeight = MOBILE_FILE_PREVIEW_LINE_HEIGHT
  }: { topInset: number; viewportHeight: number; lineHeight?: number }
): number {
  const lineTop = topInset + Math.max(0, line - 1) * lineHeight
  return Math.max(0, lineTop - TARGET_VIEW_POSITION * (viewportHeight - lineHeight))
}

const TARGET_VIEW_POSITION = 0.3

function parsePositiveInteger(value: string | undefined): number | null {
  if (!value || !/^\d+$/.test(value)) {
    return null
  }
  const parsed = Number.parseInt(value, 10)
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null
}
