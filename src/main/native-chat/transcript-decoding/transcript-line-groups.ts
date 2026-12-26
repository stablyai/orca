/** Moves `index` back to the first of the adjacent entries that share one transcript line offset. */
export function lineGroupStart(offsets: readonly number[], index: number): number {
  let start = index
  while (start > 0 && start < offsets.length && offsets[start - 1] === offsets[start]) {
    start--
  }
  return start
}

/** Start of the newest `limit` entries (none when non-positive), widened to whole line groups. */
export function lineGroupPageStart(offsets: readonly number[], limit: number): number {
  return lineGroupStart(offsets, limit > 0 ? Math.max(0, offsets.length - limit) : offsets.length)
}

/** Keeps at most `fitting` leading entries without splitting a line group; always keeps one group. */
export function wholeLineCount(lineEnds: readonly number[], fitting: number): number {
  const kept = lineGroupStart(lineEnds, fitting)
  if (kept > 0 || fitting === 0) {
    return kept
  }
  let end = fitting
  while (end < lineEnds.length && lineEnds[end - 1] === lineEnds[end]) {
    end++
  }
  return end
}
