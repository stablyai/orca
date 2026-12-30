import type { VirtualizedScrollAnchor } from './useVirtualizedScrollAnchor'

type Anchor = NonNullable<VirtualizedScrollAnchor>

/** Rows that stayed put: the longest run of surviving rows still in their previous relative order. */
function findUnmovedKeys(
  previousIndexByKey: ReadonlyMap<string, number>,
  nextIndexByKey: ReadonlyMap<string, number>
): ReadonlySet<string> {
  const survivors = [...previousIndexByKey]
    .filter(([key]) => nextIndexByKey.has(key))
    .sort((a, b) => a[1] - b[1])
    .map(([key]) => key)
  const nextIndexes = survivors.map((key) => nextIndexByKey.get(key)!)
  // Patience sorting: tails[n] ends the lowest-ending ordered run of length n + 1.
  const tails: number[] = []
  const predecessors: number[] = []
  nextIndexes.forEach((nextIndex, position) => {
    let low = 0
    let high = tails.length
    while (low < high) {
      const middle = (low + high) >>> 1
      if (nextIndexes[tails[middle]] < nextIndex) {
        low = middle + 1
      } else {
        high = middle
      }
    }
    predecessors.push(low > 0 ? tails[low - 1] : -1)
    tails[low] = position
  })
  const unmoved = new Set<string>()
  for (let position = tails.at(-1) ?? -1; position !== -1; position = predecessors[position]) {
    unmoved.add(survivors[position])
  }
  return unmoved
}

/** When the anchor row itself was re-ranked, anchor to the next visible row that stayed put. */
export function reanchorAfterReorder(
  anchor: Anchor,
  previousIndexByKey: ReadonlyMap<string, number>,
  nextIndexByKey: ReadonlyMap<string, number>
): Anchor {
  // A removed anchor row already falls back to its neighbors.
  if (!previousIndexByKey.has(anchor.key) || !nextIndexByKey.has(anchor.key)) {
    return anchor
  }
  const unmoved = findUnmovedKeys(previousIndexByKey, nextIndexByKey)
  if (unmoved.has(anchor.key)) {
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
