import type { Range } from '@tanstack/react-virtual'

export function getCombinedDiffRenderRange(
  range: Range,
  estimateHeight: (index: number) => number,
  viewportHeight: number,
  heldIndex = -1
): number[] {
  let start = range.startIndex
  let end = range.endIndex
  const budget = Math.max(0, viewportHeight)
  let height = 0
  while (start > 0 && range.startIndex - start < range.overscan) {
    height += estimateHeight(start - 1)
    if (height > budget) {
      break
    }
    start -= 1
  }
  height = 0
  while (end + 1 < range.count && end - range.endIndex < range.overscan) {
    height += estimateHeight(end + 1)
    if (height > budget) {
      break
    }
    end += 1
  }
  const indices = Array.from({ length: end - start + 1 }, (_, offset) => start + offset)
  // New heights can push the file being read out of range; unmounting it would start its editor over.
  return [...new Set(indices).add(heldIndex)].filter((i) => i >= 0).sort((a, b) => a - b)
}
