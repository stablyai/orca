/** A drawn row in layout coordinates: `top` is its distance from the content start, which is the newest end. */
export type SubagentSheetCell = { key: string; top: number; height: number }

/** The row at the reader's newest-side edge and where it sat when the reader was at `offset`. */
export type SubagentSheetAnchor = { key: string; top: number; offset: number }

// Rows are in content order, newest first; the anchor is the first one still showing past the offset.
export function pickSubagentSheetAnchor(
  cells: readonly SubagentSheetCell[],
  offset: number
): SubagentSheetAnchor | null {
  const cell = cells.find((c) => c.top + c.height > offset)
  return cell ? { key: cell.key, top: cell.top, offset } : null
}

/** How far to scroll so the anchor row stays put: growth before it (newest end) moves it, growth after it (older pages) does not. */
export function subagentSheetAnchorShift(
  anchor: SubagentSheetAnchor | null,
  topNow: number | undefined,
  nearTail: number
): number {
  if (!anchor || topNow === undefined || anchor.offset <= nearTail) {
    return 0
  }
  return topNow - anchor.top
}
