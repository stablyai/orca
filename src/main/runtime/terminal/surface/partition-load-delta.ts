// Tracks partial-reload delta chains across PartitionLoads without forcing deferred `.loaded` materialization.

import { createDeltaLineage } from '../../../../shared/collections/delta-lineage'
import type { PartitionLoad } from './deferred-partition-merge'
import { MAX_PARTIAL_RELOAD_DELTA_CHAIN } from './workspace-layout-partition-merge'

const loadLineage = createDeltaLineage<PartitionLoad, { keys: readonly string[]; moved: boolean }>(
  MAX_PARTIAL_RELOAD_DELTA_CHAIN
)

export function recordLoadDelta(
  load: PartitionLoad,
  previous: PartitionLoad,
  keys: readonly string[],
  moved: boolean
): void {
  loadLineage.record(previous, load, { keys, moved })
}

/** Collect keys reloaded between two PartitionLoads without forcing deferred `.loaded` materialization. */
export function partialLoadDeltaBetween(
  previous: PartitionLoad,
  current: PartitionLoad
): { keys: Set<string>; moved: boolean } | null {
  if (previous === current) {
    return { keys: new Set(), moved: false }
  }
  const entries = loadLineage.between(previous, current)
  if (!entries) {
    return null
  }
  const keys = new Set<string>()
  let moved = false
  for (const entry of entries) {
    moved ||= entry.moved
    for (const key of entry.keys) {
      keys.add(key)
    }
  }
  return { keys, moved }
}
