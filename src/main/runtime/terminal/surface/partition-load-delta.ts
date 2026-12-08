// Tracks partial-reload delta chains across PartitionLoads without forcing deferred `.loaded` materialization.

import type { PartitionLoad } from './deferred-partition-merge'
import { MAX_PARTIAL_RELOAD_DELTA_CHAIN } from './workspace-layout-partition-merge'

type LoadDeltaLog = {
  nextRevision: number
  entries: { revision: number; keys: readonly string[]; moved: boolean }[]
}

const partitionLoadRevisions = new WeakMap<PartitionLoad, { log: LoadDeltaLog; revision: number }>()

export function recordLoadDelta(
  load: PartitionLoad,
  previous: PartitionLoad,
  keys: readonly string[],
  moved: boolean
): void {
  const prevInfo = partitionLoadRevisions.get(previous)
  if (prevInfo && prevInfo.revision === prevInfo.log.nextRevision) {
    const revision = ++prevInfo.log.nextRevision
    prevInfo.log.entries.push({ revision, keys, moved })
    if (prevInfo.log.entries.length > MAX_PARTIAL_RELOAD_DELTA_CHAIN) {
      prevInfo.log.entries.shift()
    }
    partitionLoadRevisions.set(load, { log: prevInfo.log, revision })
    return
  }
  const log: LoadDeltaLog = {
    nextRevision: 1,
    entries: [{ revision: 1, keys, moved }]
  }
  partitionLoadRevisions.set(previous, { log, revision: 0 })
  partitionLoadRevisions.set(load, { log, revision: 1 })
}

/** Collect keys reloaded between two PartitionLoads without forcing deferred `.loaded` materialization. */
export function partialLoadDeltaBetween(
  previous: PartitionLoad,
  current: PartitionLoad
): { keys: Set<string>; moved: boolean } | null {
  if (previous === current) {
    return { keys: new Set(), moved: false }
  }
  const prevInfo = partitionLoadRevisions.get(previous)
  const currInfo = partitionLoadRevisions.get(current)
  if (
    !prevInfo ||
    !currInfo ||
    prevInfo.log !== currInfo.log ||
    currInfo.revision <= prevInfo.revision
  ) {
    return null
  }
  const { entries } = currInfo.log
  if (
    entries.length === 0 ||
    currInfo.revision - prevInfo.revision > MAX_PARTIAL_RELOAD_DELTA_CHAIN ||
    entries[0]!.revision > prevInfo.revision + 1
  ) {
    return null
  }
  const keys = new Set<string>()
  let moved = false
  for (const entry of entries) {
    if (entry.revision <= prevInfo.revision) {
      continue
    }
    if (entry.revision > currInfo.revision) {
      break
    }
    if (entry.moved) {
      moved = true
    }
    for (const key of entry.keys) {
      keys.add(key)
    }
  }
  return { keys, moved }
}
