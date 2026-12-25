// Per-leaf helpers for the incremental window-graph install path.

import type { RuntimeSyncedLeaf } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { WorkspacePartitionedMap } from '../terminal/identity/workspace-partitioned-map'
import type { RuntimeLeafRecord } from '../terminal/records/runtime-terminal-state-records'
import type { ComposedGraphDelta } from '../terminal/surface/incremental-main-surface-composer'
import type { LeafRecordReuse } from './unchanged-leaf-record'

const EMPTY_LEAF_KEY_SET: ReadonlySet<string> = new Set()

/** Collects candidate leaves for incremental install (touched + dirty-PTY + provisionally retained leaves, or all bound leaves when `dirtyPtyIds` is null). */
export function collectIncrementalCandidateLeaves(
  graphDelta: ComposedGraphDelta,
  leavesByPtyId: ReadonlyMap<string, readonly RuntimeLeafRecord[]>,
  removedLeafKeySet: ReadonlySet<string>,
  leafRecordReuse: LeafRecordReuse,
  getLeafKey: (tabId: string, leafId: string) => string,
  dirtyPtyIds: ReadonlySet<string> | null = null,
  provisionalRetainedLeafKeys: ReadonlySet<string> = EMPTY_LEAF_KEY_SET
): Map<string, RuntimeSyncedLeaf> | null {
  const candidateLeaves = new Map<string, RuntimeSyncedLeaf>()
  for (const leaf of graphDelta.upsertLeaves) {
    candidateLeaves.set(leafRecordReuse.keyOf(leaf, getLeafKey), leaf)
  }
  if (dirtyPtyIds === null) {
    for (const [leafKey, leaf] of graphDelta.boundComposedLeaves) {
      if (!candidateLeaves.has(leafKey)) {
        candidateLeaves.set(leafKey, leaf)
      }
    }
    for (const group of leavesByPtyId.values()) {
      for (const existingLeaf of group) {
        const leafKey = getLeafKey(existingLeaf.tabId, existingLeaf.leafId)
        if (removedLeafKeySet.has(leafKey) || candidateLeaves.has(leafKey)) {
          continue
        }
        const composed = graphDelta.getComposedLeaf(leafKey)
        if (!composed) {
          return null
        }
        candidateLeaves.set(leafKey, composed)
      }
    }
    return candidateLeaves
  }
  for (const ptyId of dirtyPtyIds) {
    const group = leavesByPtyId.get(ptyId)
    if (!group) {
      continue
    }
    for (const existingLeaf of group) {
      const leafKey = getLeafKey(existingLeaf.tabId, existingLeaf.leafId)
      if (removedLeafKeySet.has(leafKey) || candidateLeaves.has(leafKey)) {
        continue
      }
      const composed = graphDelta.getComposedLeaf(leafKey)
      if (!composed) {
        return null
      }
      candidateLeaves.set(leafKey, composed)
    }
  }
  if (provisionalRetainedLeafKeys.size > 0) {
    for (const leafKey of provisionalRetainedLeafKeys) {
      if (removedLeafKeySet.has(leafKey) || candidateLeaves.has(leafKey)) {
        continue
      }
      const composed = graphDelta.getComposedLeaf(leafKey)
      if (!composed) {
        return null
      }
      candidateLeaves.set(leafKey, composed)
    }
  }
  return candidateLeaves
}

/** Order only the bound candidate keys in canonical leaf order without scanning all leaves. */
export function orderUpsertedPtyKeys(
  upsertedRecords: ReadonlyMap<string, RuntimeLeafRecord>,
  leavesAfter: ReadonlyMap<string, RuntimeLeafRecord>,
  graphDelta: ComposedGraphDelta,
  getLeafKey: (tabId: string, leafId: string) => string
): Iterable<string> {
  if (!(leavesAfter instanceof WorkspacePartitionedMap)) {
    return graphDelta.canonicalLeaves
      .map((entry) => getLeafKey(entry.tabId, entry.leafId))
      .filter((key) => upsertedRecords.has(key))
  }
  const positioned: { key: string; slot: number; index: number }[] = []
  for (const key of upsertedRecords.keys()) {
    const leaf = leavesAfter.get(key)
    if (!leaf?.ptyId) {
      continue
    }
    const order = leavesAfter.orderKeyOf(key)
    if (!order) {
      return graphDelta.canonicalLeaves
        .map((entry) => getLeafKey(entry.tabId, entry.leafId))
        .filter((candidate) => upsertedRecords.has(candidate))
    }
    positioned.push({ key, slot: order.slot, index: order.index })
  }
  if (positioned.length <= 1) {
    return positioned.map((entry) => entry.key)
  }
  positioned.sort((a, b) => (a.slot !== b.slot ? a.slot - b.slot : a.index - b.index))
  return positioned.map((entry) => entry.key)
}

/** Builds a leavesByPtyId map from only the installed copies of candidate leaf keys. */
export function buildLeafPtyIndexForKeys(
  leafKeys: Iterable<string>,
  installedLeaves: ReadonlyMap<string, RuntimeLeafRecord>
): Map<string, RuntimeLeafRecord[]> {
  const next = new Map<string, RuntimeLeafRecord[]>()
  for (const leafKey of leafKeys) {
    const leaf = installedLeaves.get(leafKey)
    if (!leaf?.ptyId) {
      continue
    }
    const bucket = next.get(leaf.ptyId)
    if (bucket) {
      bucket.push(leaf)
    } else {
      next.set(leaf.ptyId, [leaf])
    }
  }
  return next
}

/** Reconciles one removed leaf on the incremental window-graph path (graphStatus === 'ready'). */
export function reconcileRemovedWindowGraphLeaf(args: {
  oldLeafKey: string
  oldLeaf: RuntimeLeafRecord
  nextPtyIds: ReadonlySet<string>
  markPtyColdParked: (ptyId: string) => void
  getIncarnationHandle: (
    ptyId: string
  ) => { handle: string; incarnationId: string | null } | undefined
  getHandleByPtyId: (ptyId: string) => string | undefined
  getHandleByLeafKey: (leafKey: string) => string | undefined
  onProcesslessLeafDropped: (leafKey: string) => void
  unbindLeaf: (leafKey: string) => void
  carrySleptLeafHandle: (leafKey: string) => boolean
  invalidateLeafHandle: (leafKey: string) => void
}): void {
  const { oldLeafKey, oldLeaf, nextPtyIds } = args
  if (oldLeaf.ptyId === null) {
    args.onProcesslessLeafDropped(oldLeafKey)
  }
  if (oldLeaf.ptyId && !nextPtyIds.has(oldLeaf.ptyId)) {
    args.markPtyColdParked(oldLeaf.ptyId)
  }
  const retainedIncarnation = oldLeaf.ptyId ? args.getIncarnationHandle(oldLeaf.ptyId) : undefined
  if (oldLeaf.ptyId && nextPtyIds.has(oldLeaf.ptyId)) {
    const oldHandle = args.getHandleByLeafKey(oldLeafKey)
    const incarnationHandle = retainedIncarnation?.handle
    if (
      oldHandle !== undefined &&
      (oldHandle === args.getHandleByPtyId(oldLeaf.ptyId) || oldHandle === incarnationHandle)
    ) {
      args.unbindLeaf(oldLeafKey)
    } else {
      args.invalidateLeafHandle(oldLeafKey)
    }
  } else if (!args.carrySleptLeafHandle(oldLeafKey)) {
    args.invalidateLeafHandle(oldLeafKey)
  }
}

/** Computes visible-graph, activity-fact, and orchestration diffs across only touched leaf keys. */
export function summarizeTouchedLeafChanges(args: {
  actuallyRemovedKeys: readonly string[]
  upsertedKeys: Iterable<string>
  previousLeafSnapshots: ReadonlyMap<string, RuntimeLeafRecord>
  installedLeaves: ReadonlyMap<string, RuntimeLeafRecord>
  visibleChangedWorktrees: Set<string>
  leafPtyChangedWorktrees: Set<string>
}): boolean {
  let orchestrationRelevantChanged = args.actuallyRemovedKeys.length > 0
  for (const oldLeafKey of args.actuallyRemovedKeys) {
    const prev = args.previousLeafSnapshots.get(oldLeafKey)
    if (prev) {
      args.visibleChangedWorktrees.add(prev.worktreeId)
      args.leafPtyChangedWorktrees.add(prev.worktreeId)
    }
  }
  for (const leafKey of args.upsertedKeys) {
    const prev = args.previousLeafSnapshots.get(leafKey)
    const current = args.installedLeaves.get(leafKey)
    if (!prev && current) {
      args.visibleChangedWorktrees.add(current.worktreeId)
      args.leafPtyChangedWorktrees.add(current.worktreeId)
      orchestrationRelevantChanged = true
    } else if (prev && current && prev !== current) {
      if (
        prev.ptyId !== current.ptyId ||
        prev.connected !== current.connected ||
        prev.paneTitle !== current.paneTitle ||
        prev.paneTitleAuthoritativeRevision !== current.paneTitleAuthoritativeRevision
      ) {
        args.visibleChangedWorktrees.add(current.worktreeId)
      }
      if (prev.ptyId !== current.ptyId || prev.worktreeId !== current.worktreeId) {
        args.leafPtyChangedWorktrees.add(prev.worktreeId)
        args.leafPtyChangedWorktrees.add(current.worktreeId)
      }
      if (
        prev.ptyId !== current.ptyId ||
        prev.ptyGeneration !== current.ptyGeneration ||
        prev.connected !== current.connected ||
        prev.writable !== current.writable ||
        prev.worktreeId !== current.worktreeId
      ) {
        orchestrationRelevantChanged = true
      }
    }
  }
  return orchestrationRelevantChanged
}

/** Collects processless leaf candidates sharing `leafId` without scanning the whole leaf map. */
export function collectSleptMoveCandidates(
  oldLeafKey: string,
  leafId: string,
  candidateKeysForLeafId: Iterable<string>,
  currentLeaves: ReadonlyMap<string, RuntimeLeafRecord>,
  upsertedRecords: ReadonlyMap<string, RuntimeLeafRecord>,
  removedLeafKeys: ReadonlySet<string>
): Map<string, RuntimeLeafRecord> {
  const candidates = new Map<string, RuntimeLeafRecord>()
  for (const key of candidateKeysForLeafId) {
    if (key === oldLeafKey || removedLeafKeys.has(key)) {
      continue
    }
    const leaf = upsertedRecords.get(key) ?? currentLeaves.get(key)
    if (leaf && leaf.ptyId === null) {
      candidates.set(key, leaf)
    }
  }
  for (const [key, leaf] of upsertedRecords) {
    if (key !== oldLeafKey && leaf.leafId === leafId && leaf.ptyId === null) {
      candidates.set(key, leaf)
    }
  }
  return candidates
}

const processlessLeafIndexes = new WeakMap<
  ReadonlyMap<string, RuntimeLeafRecord>,
  Map<string, [string, RuntimeLeafRecord][]>
>()

/** One pass per graph: each removed slept pane finds its moved leaf by id, not by scanning the graph. */
export function processlessLeavesById(
  leaves: ReadonlyMap<string, RuntimeLeafRecord>
): Map<string, [string, RuntimeLeafRecord][]> {
  let index = processlessLeafIndexes.get(leaves)
  if (!index) {
    index = new Map()
    for (const [leafKey, leaf] of leaves) {
      if (leaf.ptyId === null) {
        index.set(leaf.leafId, [...(index.get(leaf.leafId) ?? []), [leafKey, leaf]])
      }
    }
    processlessLeafIndexes.set(leaves, index)
  }
  return index
}
