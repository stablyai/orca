type Box = { top: number; bottom: number; left: number; right: number }
export type GrabSegment = { top: number; height: number; left?: number }

// Why: keep a press on the row's edge pixel with the row.
const ROW_SLACK_PX = 1

/**
 * Grab-area pieces of a vertical seam, in px from its top: its whole length minus every rendered tab
 * row that reaches into the grab band (the seam plus `reachPx` to its right), so tabs and their
 * buttons keep their presses. A row beside a narrow nested column can start a few px past the seam.
 */
export function getThinSeamGrabSegments(
  seam: Box,
  rows: readonly Box[],
  reachPx: number,
  leftGaps: readonly Box[] = []
): GrabSegment[] {
  const gaps = rows
    .filter((row) => rowReachesSeam(seam, row, reachPx))
    .map((row) => ({
      top: row.top - seam.top - ROW_SLACK_PX,
      bottom: row.bottom - seam.top + ROW_SLACK_PX
    }))
    .sort((a, b) => a.top - b.top)
  const length = seam.bottom - seam.top
  const segments: GrabSegment[] = []
  let from = 0
  for (const gap of gaps) {
    // A row starting below the seam still overlaps the band sideways; never grow a segment past the seam.
    const end = Math.min(gap.top, length)
    if (end > from) {
      segments.push({ top: from, height: end - from })
    }
    from = Math.max(from, gap.bottom)
  }
  if (length > from) {
    segments.push({ top: from, height: length - from })
  }
  // Clip only the reverse reach beside left-hand controls; the seam and right reach stay live.
  if (!leftGaps.length) {
    return segments
  }
  const clipped: GrabSegment[] = []
  // Left groups touching this edge are in top-to-bottom tree order.
  let index = 0
  for (const segment of segments) {
    let start = segment.top
    const end = start + segment.height
    for (; index < leftGaps.length; index++) {
      const gap = leftGaps[index]!
      if (gap.top >= seam.top + end) {
        break
      }
      const top = Math.max(start, gap.top - seam.top)
      const bottom = Math.min(end, gap.bottom - seam.top)
      if (bottom <= top) {
        continue
      }
      if (top > start) {
        clipped.push({ top: start, height: top - start })
      }
      clipped.push({ top, height: bottom - top, left: 0 })
      start = bottom
      if (start === end) {
        break
      }
    }
    if (start < end) {
      clipped.push({ top: start, height: end - start })
    }
  }
  return clipped
}

/** Whether a rendered tab row reaches into the seam's grab band (the seam plus `reachPx` to its right). */
export function rowReachesSeam(seam: Box, row: Box, reachPx: number): boolean {
  return row.left < seam.right + reachPx && row.right > seam.left && row.bottom > row.top
}

export function sameGrabSegments(a: readonly GrabSegment[], b: readonly GrabSegment[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (segment, index) =>
        segment.top === b[index].top &&
        segment.height === b[index].height &&
        segment.left === b[index].left
    )
  )
}
