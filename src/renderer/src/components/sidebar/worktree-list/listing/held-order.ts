import type { WorkspaceSortBy } from '../../../../../../shared/workspace-view/workspace-row-sort'

// Keep saved smart ranks and the incremental sorter in their natural order.
export function workspaceDisplayOrder(
  ids: string[],
  sortBy: WorkspaceSortBy,
  reverse: boolean
): string[] {
  return reverse && sortBy !== 'manual' ? ids.toReversed() : ids
}

/** While engaged, retain existing positions, remove departed rows and insert arrivals by next order; reuse equal arrays. */
export function mergeHeldOrder(held: string[], next: readonly string[]): string[] {
  const positions = new Map<string, number>()
  next.forEach((id, index) => positions.set(id, index))
  const kept = held.filter((id) => positions.has(id))
  if (kept.length === held.length && kept.length === next.length) {
    return held
  }
  const heldIds = new Set(held)
  // Repeated IDs can change which occurrence is first after each insertion.
  if (positions.size !== next.length || heldIds.size !== held.length) {
    next.forEach((id, index) => {
      if (!heldIds.has(id)) {
        kept.splice(index === 0 ? 0 : kept.indexOf(next[index - 1]) + 1, 0, id)
      }
    })
    return kept
  }

  const merged: string[] = []
  function appendArrivals(start: number): void {
    for (let i = start; i < next.length && !heldIds.has(next[i]); i++) {
      merged.push(next[i])
    }
  }
  appendArrivals(0)
  for (const id of kept) {
    merged.push(id)
    appendArrivals(positions.get(id)! + 1)
  }
  return merged
}
