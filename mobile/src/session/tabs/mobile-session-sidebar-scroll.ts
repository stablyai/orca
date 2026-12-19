export const SIDEBAR_SCROLL_HAIRLINE_THRESHOLD = 2

export function isSidebarHeaderScrolled(offsetY: number): boolean {
  return offsetY > SIDEBAR_SCROLL_HAIRLINE_THRESHOLD
}

/** Target ScrollView y to reveal the active row below the pinned header, or null if already visible. */
export function computeSidebarRevealScrollY({
  rowY,
  rowHeight,
  offsetY = 0,
  viewportHeight,
  coveredBottom
}: {
  rowY: number
  rowHeight: number
  offsetY?: number
  viewportHeight: number
  coveredBottom: number
}): number | null {
  if (
    viewportHeight <= 0 ||
    (rowY >= offsetY && rowY + rowHeight <= offsetY + viewportHeight - coveredBottom)
  ) {
    return null
  }
  const spaceAboveRow = Math.max(0, viewportHeight - coveredBottom - rowHeight)
  return Math.max(0, rowY - Math.min(viewportHeight / 3, spaceAboveRow))
}
