// Incremental reverse-index (`leavesByPtyId`) patching and surviving-PTY checks for window-graph installs.

import { diffJsonValues } from '../../../shared/workspace-layout/layout-cache-oracle-diff'
import { WorkspacePartitionedMap } from '../terminal/identity/workspace-partitioned-map'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../terminal/records/runtime-terminal-state-records'
import type { ComposedGraphDelta } from '../terminal/surface/incremental-main-surface-composer'
import { verifyIncrementalWindowGraphInstall } from '../terminal/surface/graph-sync-cache-oracle'
import { buildSyncedLeafRecord } from './sync-leaf-record'
import * as windowGraphLeaves from './window-graph-stale-leaves'

/** Ensures `nextPtyIds` includes any removed leaf's PTY still held by an untouched leaf. */
export function addSurvivingRemovedPtyIds(args: {
  removedLeafKeys: readonly string[]
  leavesBefore: ReadonlyMap<string, RuntimeLeafRecord>
  leavesByPtyId: ReadonlyMap<string, readonly RuntimeLeafRecord[]>
  upsertedRecords: ReadonlyMap<string, RuntimeLeafRecord>
  removedLeafKeySet: ReadonlySet<string>
  nextPtyIds: Set<string>
  getLeafKey: (tabId: string, leafId: string) => string
}): void {
  const {
    removedLeafKeys,
    leavesBefore,
    leavesByPtyId,
    upsertedRecords,
    removedLeafKeySet,
    nextPtyIds,
    getLeafKey
  } = args
  for (const oldLeafKey of removedLeafKeys) {
    const ptyId = leavesBefore.get(oldLeafKey)?.ptyId
    if (!ptyId || nextPtyIds.has(ptyId)) {
      continue
    }
    const existingGroup = leavesByPtyId.get(ptyId)
    if (!existingGroup) {
      continue
    }
    for (const leaf of existingGroup) {
      const key = getLeafKey(leaf.tabId, leaf.leafId)
      if (!removedLeafKeySet.has(key) && !upsertedRecords.has(key)) {
        nextPtyIds.add(ptyId)
        break
      }
    }
  }
}

function sortMultiLeafBucket(
  bucket: RuntimeLeafRecord[],
  leavesAfter: ReadonlyMap<string, RuntimeLeafRecord>,
  graphDelta: ComposedGraphDelta,
  getLeafKey: (tabId: string, leafId: string) => string
): RuntimeLeafRecord[] {
  if (leavesAfter instanceof WorkspacePartitionedMap) {
    const positioned: { leaf: RuntimeLeafRecord; slot: number; index: number }[] = []
    let allOrdered = true
    for (const leaf of bucket) {
      const order = leavesAfter.orderKeyOf(getLeafKey(leaf.tabId, leaf.leafId))
      if (!order) {
        allOrdered = false
        break
      }
      positioned.push({ leaf, slot: order.slot, index: order.index })
    }
    if (allOrdered) {
      positioned.sort((a, b) => (a.slot !== b.slot ? a.slot - b.slot : a.index - b.index))
      return positioned.map((entry) => entry.leaf)
    }
  }
  const byKey = new Map(bucket.map((leaf) => [getLeafKey(leaf.tabId, leaf.leafId), leaf]))
  const ordered: RuntimeLeafRecord[] = []
  for (const entry of graphDelta.canonicalLeaves) {
    const leaf = byKey.get(getLeafKey(entry.tabId, entry.leafId))
    if (leaf) {
      ordered.push(leaf)
    }
  }
  return ordered.length === bucket.length ? ordered : bucket
}

function removeKeyFromPtyBucket(
  leavesByPtyId: Map<string, readonly RuntimeLeafRecord[]>,
  ptyId: string,
  leafKey: string,
  getLeafKey: (tabId: string, leafId: string) => string
): void {
  const bucket = leavesByPtyId.get(ptyId)
  if (!bucket) {
    return
  }
  const filtered = bucket.filter((leaf) => getLeafKey(leaf.tabId, leaf.leafId) !== leafKey)
  if (filtered.length === 0) {
    leavesByPtyId.delete(ptyId)
  } else if (filtered.length !== bucket.length) {
    leavesByPtyId.set(ptyId, filtered)
  }
}

/** Patches `leavesByPtyId` in-place for only affected keys while preserving canonical order in multi-leaf buckets. */
export function patchLeafPtyIndex(args: {
  leavesByPtyId: Map<string, readonly RuntimeLeafRecord[]>
  actuallyRemovedKeys: readonly string[]
  upsertedRecords: ReadonlyMap<string, RuntimeLeafRecord>
  previousLeafSnapshots: ReadonlyMap<string, RuntimeLeafRecord>
  leavesAfter: ReadonlyMap<string, RuntimeLeafRecord>
  graphDelta: ComposedGraphDelta
  getLeafKey: (tabId: string, leafId: string) => string
}): void {
  const {
    leavesByPtyId,
    actuallyRemovedKeys,
    upsertedRecords,
    previousLeafSnapshots,
    leavesAfter,
    graphDelta,
    getLeafKey
  } = args
  let multiLeafDirtyPtyIds: Set<string> | null = null
  for (const oldLeafKey of actuallyRemovedKeys) {
    const oldPtyId = previousLeafSnapshots.get(oldLeafKey)?.ptyId
    if (oldPtyId) {
      removeKeyFromPtyBucket(leavesByPtyId, oldPtyId, oldLeafKey, getLeafKey)
    }
  }
  for (const leafKey of upsertedRecords.keys()) {
    const prev = previousLeafSnapshots.get(leafKey)
    const next = leavesAfter.get(leafKey)
    if (prev === next && !graphDelta.leavesOrderChanged) {
      continue
    }
    if (prev?.ptyId && prev.ptyId !== next?.ptyId) {
      removeKeyFromPtyBucket(leavesByPtyId, prev.ptyId, leafKey, getLeafKey)
    }
    if (!next?.ptyId) {
      continue
    }
    const existing = leavesByPtyId.get(next.ptyId)
    if (!existing || existing.length === 0) {
      leavesByPtyId.set(next.ptyId, [next])
      continue
    }
    const replaced = existing.slice()
    const index = replaced.findIndex((leaf) => getLeafKey(leaf.tabId, leaf.leafId) === leafKey)
    if (index !== -1) {
      replaced[index] = next
    } else {
      replaced.push(next)
    }
    leavesByPtyId.set(next.ptyId, replaced)
    if (replaced.length > 1) {
      ;(multiLeafDirtyPtyIds ??= new Set()).add(next.ptyId)
    }
  }
  if (graphDelta.leavesOrderChanged) {
    if (graphDelta.singleWorkspaceLeafScope) {
      for (const leafKey of graphDelta.singleWorkspaceLeafScope.orderedKeys) {
        const ptyId = leavesAfter.get(leafKey)?.ptyId
        if (ptyId && (leavesByPtyId.get(ptyId)?.length ?? 0) > 1) {
          ;(multiLeafDirtyPtyIds ??= new Set()).add(ptyId)
        }
      }
    } else {
      for (const [ptyId, bucket] of leavesByPtyId) {
        if (bucket.length > 1) {
          ;(multiLeafDirtyPtyIds ??= new Set()).add(ptyId)
        }
      }
    }
  }
  if (multiLeafDirtyPtyIds) {
    for (const ptyId of multiLeafDirtyPtyIds) {
      const bucket = leavesByPtyId.get(ptyId)
      if (bucket && bucket.length > 1) {
        leavesByPtyId.set(
          ptyId,
          sortMultiLeafBucket(bucket.slice(), leavesAfter, graphDelta, getLeafKey)
        )
      }
    }
  }
}

/** Oracle check under ORCA_LAYOUT_CACHE_ORACLE: verify skipped bound leaves and patched leavesByPtyId equal a full walk. */
export function verifyIncrementalInstallAgainstFullWalk(args: {
  graphDelta: ComposedGraphDelta
  candidateLeaves: ReadonlyMap<string, unknown>
  removedLeafKeySet: ReadonlySet<string>
  leavesAfter: ReadonlyMap<string, RuntimeLeafRecord>
  actualLeavesByPtyId: ReadonlyMap<string, readonly RuntimeLeafRecord[]>
  ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>
  owns: (worktreeId: string) => boolean
  graphLeafConnected: (ptyId: string | null, worktreeId: string, mainOwns: boolean) => boolean
  isLeafRemountingLivePty: (ptyId: string, incomingPtyIds: Set<string>) => boolean
  getIncomingPtyIds: () => Set<string>
  getLeafKey: (tabId: string, leafId: string) => string
  graphSyncedAt: number
}): void {
  const {
    graphDelta,
    candidateLeaves,
    removedLeafKeySet,
    leavesAfter,
    actualLeavesByPtyId,
    ptysById,
    owns,
    graphLeafConnected,
    isLeafRemountingLivePty,
    getIncomingPtyIds,
    getLeafKey,
    graphSyncedAt
  } = args
  const skippedLeafDiffs: string[] = []
  const checkedKeys = new Set<string>()
  const checkSkipped = (leafKey: string): void => {
    if (
      skippedLeafDiffs.length >= 8 ||
      checkedKeys.has(leafKey) ||
      candidateLeaves.has(leafKey) ||
      removedLeafKeySet.has(leafKey)
    ) {
      return
    }
    checkedKeys.add(leafKey)
    const composed = graphDelta.getComposedLeaf(leafKey)
    const installed = leavesAfter.get(leafKey)
    if (!composed || !installed) {
      skippedLeafDiffs.push(
        `skipped[${JSON.stringify(leafKey)}]: composed=${Boolean(composed)} installed=${Boolean(installed)}`
      )
      return
    }
    const { ptyId, ptyGeneration } = windowGraphLeaves.resolveIncomingLeafPty(
      composed,
      installed,
      false,
      (id) => isLeafRemountingLivePty(id, getIncomingPtyIds())
    )
    const existingPty = ptyId ? ptysById.get(ptyId) : undefined
    const connected = graphLeafConnected(ptyId, composed.worktreeId, owns(composed.worktreeId))
    const rebuilt = buildSyncedLeafRecord({
      leaf: composed,
      existing: installed,
      existingPty,
      ptyId,
      ptyGeneration,
      connected,
      writable: connected,
      graphSyncedAt
    })
    skippedLeafDiffs.push(
      ...diffJsonValues(`skipped[${JSON.stringify(leafKey)}]`, installed, rebuilt)
    )
  }
  for (const leafKey of graphDelta.boundComposedLeaves.keys()) {
    checkSkipped(leafKey)
  }
  for (const group of actualLeavesByPtyId.values()) {
    for (const leaf of group) {
      checkSkipped(getLeafKey(leaf.tabId, leaf.leafId))
    }
  }
  verifyIncrementalWindowGraphInstall({
    leavesAfter,
    actualLeavesByPtyId,
    skippedLeafDiffs,
    getLeafKey
  })
}
