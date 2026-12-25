/** A drawn row in layout coordinates: `top` is its distance from the content start, which is the newest end. */
export type SubagentSheetCell = { key: string; top: number; height: number }

/** The row at the reader's newest-side edge, its older-side edge, and the offset it was read at. */
export type SubagentSheetAnchor = { key: string; edge: number; offset: number }

// Rows are in content order, newest first; the anchor is the first one still showing past the offset.
export function pickSubagentSheetAnchor(
  cells: readonly SubagentSheetCell[],
  offset: number
): SubagentSheetAnchor | null {
  const cell = cells.find((c) => c.top + c.height > offset)
  return cell ? { key: cell.key, edge: cell.top + cell.height, offset } : null
}

/**
 * How far to scroll so the reader's text stays put. Pin the anchor's older edge: streamed text lands at its
 * newest edge, so that edge never moves even when the reader is inside the growing row; older pages move neither.
 */
export function subagentSheetAnchorShift(
  anchor: SubagentSheetAnchor | null,
  edgeNow: number | undefined,
  nearTail: number
): number {
  if (!anchor || edgeNow === undefined || anchor.offset <= nearTail) {
    return 0
  }
  return edgeNow - anchor.edge
}
