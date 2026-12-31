import type { VirtualizedScrollAnchor } from './useVirtualizedScrollAnchor'

type Anchor = NonNullable<VirtualizedScrollAnchor>

type SurvivingRow = { key: string; previous: number; next: number }

/** The longest run of rows still in their previous relative order. */
function findLongestOrderedRun(rows: readonly SurvivingRow[]): ReadonlySet<string> {
  // Patience sorting: tails[n] ends the lowest-ending ordered run of length n + 1.
  const tails: number[] = []
  const predecessors: number[] = []
  rows.forEach((row, position) => {
    let low = 0
    let high = tails.length
    while (low < high) {
      const middle = (low + high) >>> 1
      if (rows[tails[middle]].next < row.next) {
        low = middle + 1
      } else {
        high = middle
      }
    }
    predecessors.push(low > 0 ? tails[low - 1] : -1)
    tails[low] = position
  })
  const run = new Set<string>()
  for (let position = tails.at(-1) ?? -1; position !== -1; position = predecessors[position]) {
    run.add(rows[position].key)
  }
  return run
}

/** When the anchor row itself was re-ranked, anchor to the next visible row that stayed put. */
export function reanchorAfterReorder(
  anchor: Anchor,
  previousIndexByKey: ReadonlyMap<string, number>,
  nextIndexByKey: ReadonlyMap<string, number>
): Anchor {
  const survivors: SurvivingRow[] = []
  for (const [key, previous] of previousIndexByKey) {
    const next = nextIndexByKey.get(key)
    if (next !== undefined) {
      survivors.push({ key, previous, next })
    }
  }
  survivors.sort((a, b) => a.previous - b.previous)
  const anchorRow = survivors.find((row) => row.key === anchor.key)
  // A removed anchor row already falls back to its neighbors.
  if (!anchorRow) {
    return anchor
  }
  const unmoved = findLongestOrderedRun(survivors)
  if (unmoved.has(anchor.key)) {
    return anchor
  }
  // When neighbors swap, either one could be the row that moved; keep the anchor on such ties.
  const inOrderWithAnchor = survivors.filter(
    (row) => row !== anchorRow && row.previous < anchorRow.previous === row.next < anchorRow.next
  )
  if (findLongestOrderedRun(inOrderWithAnchor).size + 1 >= unmoved.size) {
    return anchor
  }
  const { fallbackKeys = [], fallbackOffsets = [] } = anchor
  const position = fallbackOffsets.findIndex((_, index) => unmoved.has(fallbackKeys[index]))
  if (position === -1) {
    return anchor
  }
  return {
    key: fallbackKeys[position],
    offset: fallbackOffsets[position],
    scrollTop: anchor.scrollTop,
    fallbackKeys: fallbackKeys.slice(position + 1),
    fallbackOffsets: fallbackOffsets.slice(position + 1)
  }
}
