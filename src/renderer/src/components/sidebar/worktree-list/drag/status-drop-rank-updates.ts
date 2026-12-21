import type { WorktreeManualOrderUpdate } from './worktree-manual-order-ranks'

/** Fallback reindexes the catalog; a status drop persists only the rows that realize the destination. */
export function rankUpdatesForStatusDrop(
  updates: ReadonlyMap<string, WorktreeManualOrderUpdate>,
  draggedIds: readonly string[],
  targetGroupIds: readonly string[]
): Map<string, WorktreeManualOrderUpdate> {
  const keep = new Set(draggedIds)
  for (const id of targetGroupIds) {
    keep.add(id)
  }
  const bounded = new Map<string, WorktreeManualOrderUpdate>()
  for (const [id, update] of updates) {
    if (keep.has(id)) {
      bounded.set(id, update)
    }
  }
  return bounded
}
