// Leaf steps of the incremental window-graph install, in the order the installer runs them.

import type { RuntimeSyncedLeaf } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeLeafRecord } from '../terminal/records/runtime-terminal-state-records'
import type { ComposedGraphDelta } from '../terminal/surface/incremental-main-surface-composer'
import { addSurvivingRemovedPtyIds, patchLeafPtyIndex } from './incremental-leaf-pty-index'
import type { IncrementalWindowGraphHost } from './incremental-window-graph-host'
import { buildLeafPtyIndexForKeys, orderUpsertedPtyKeys } from './incremental-window-graph-leaves'
import * as windowGraphLeaves from './window-graph-stale-leaves'

type LeavesByKey = ReadonlyMap<string, RuntimeLeafRecord>

type CandidateLeafRecords = {
  leavesBefore: LeavesByKey
  previousLeafSnapshots: Map<string, RuntimeLeafRecord>
  upsertedRecords: Map<string, RuntimeLeafRecord>
  nextPtyIds: Set<string>
  /** Main's ownership as of the last leaf recorded. */
  owns: (worktreeId: string) => boolean
}

/** Every PTY the composed graph binds, collected once and only when a leaf asks. */
export function incomingPtyIdsReader(graphDelta: ComposedGraphDelta): () => Set<string> {
  let incomingPtyIdsCache: Set<string> | null = null
  return (): Set<string> => {
    if (!incomingPtyIdsCache) {
      incomingPtyIdsCache = new Set<string>()
      for (const leaf of graphDelta.boundComposedLeaves.values()) {
        if (leaf.ptyId) {
          incomingPtyIdsCache.add(leaf.ptyId)
        }
      }
    }
    return incomingPtyIdsCache
  }
}

/** Settles each candidate leaf's PTY and builds the record that replaces it. */
export function recordCandidateLeaves(
  host: IncrementalWindowGraphHost,
  candidateLeaves: ReadonlyMap<string, RuntimeSyncedLeaf>,
  graphSyncedAt: number,
  incomingPtyIds: () => Set<string>
): CandidateLeafRecords {
  const previousLeafSnapshots = new Map<string, RuntimeLeafRecord>()
  const upsertedRecords = new Map<string, RuntimeLeafRecord>()
  const nextPtyIds = new Set<string>()
  let owns = host.captureMainOwnership()
  const leavesBefore = host.getLeaves()
  for (const [leafKey, leaf] of candidateLeaves) {
    if (leaf.ptyId) {
      if (leaf.parked) {
        host.markPtyColdParked(leaf.ptyId)
      } else {
        host.clearPtyColdParked(leaf.ptyId)
      }
    }
    const existing = leavesBefore.get(leafKey)
    if (existing) {
      previousLeafSnapshots.set(leafKey, existing)
    }
    const unchangedUnbound = host.leafRecordReuse.isUnchangedUnbound(existing, leaf)
    const { ptyId, ptyGeneration } = unchangedUnbound
      ? { ptyId: null, ptyGeneration: existing!.ptyGeneration }
      : windowGraphLeaves.resolveIncomingLeafPty(leaf, existing, false, (id) =>
          host.isLeafRemountingLivePty(id, incomingPtyIds())
        )
    const existingPty = ptyId ? host.ptysById.get(ptyId) : undefined
    const connected = unchangedUnbound
      ? false
      : host.graphLeafConnected(ptyId, leaf.worktreeId, owns(leaf.worktreeId))
    const nextLeaf = host.leafRecordReuse.record(leafKey, {
      leaf,
      existing,
      existingPty,
      ptyId,
      ptyGeneration,
      connected,
      writable: connected,
      graphSyncedAt
    })
    upsertedRecords.set(leafKey, nextLeaf)
    if (nextLeaf.ptyId) {
      nextPtyIds.add(nextLeaf.ptyId)
      if (leaf.ptyId === null) {
        host.provisionalRetainedLeafKeys.add(leafKey)
      } else if (host.provisionalRetainedLeafKeys.size > 0) {
        host.provisionalRetainedLeafKeys.delete(leafKey)
      }
    } else if (host.provisionalRetainedLeafKeys.size > 0) {
      host.provisionalRetainedLeafKeys.delete(leafKey)
    }
    if (leaf.ptyId && connected && !owns(leaf.worktreeId)) {
      host.recordNonMainLeafPtyWorktree(leaf, existing, existingPty)
      owns = host.captureMainOwnership()
    }
    if (existing && (existing.ptyId !== ptyId || existing.ptyGeneration !== ptyGeneration)) {
      host.retainOrInvalidateLeafHandle(leafKey, nextLeaf, existing.ptyId, ptyId, ptyGeneration)
    }
  }
  return { leavesBefore, previousLeafSnapshots, upsertedRecords, nextPtyIds, owns }
}

/** Lets go of the leaves the graph dropped; returns the keys that were really installed. */
export function releaseRemovedLeaves(
  host: IncrementalWindowGraphHost,
  removedLeafKeySet: ReadonlySet<string>,
  { leavesBefore, previousLeafSnapshots, upsertedRecords, nextPtyIds }: CandidateLeafRecords
): string[] {
  const { graphDelta } = host
  const actuallyRemovedKeys: string[] = []
  if (graphDelta.removedLeafKeys.length === 0) {
    return actuallyRemovedKeys
  }
  if (host.dirtyPtyIds !== null) {
    addSurvivingRemovedPtyIds({
      removedLeafKeys: graphDelta.removedLeafKeys,
      leavesBefore,
      leavesByPtyId: host.leavesByPtyId,
      upsertedRecords,
      removedLeafKeySet,
      nextPtyIds,
      getLeafKey: host.getLeafKey
    })
  }
  for (const oldLeafKey of graphDelta.removedLeafKeys) {
    const oldLeaf = leavesBefore.get(oldLeafKey)
    if (!oldLeaf) {
      continue
    }
    previousLeafSnapshots.set(oldLeafKey, oldLeaf)
    actuallyRemovedKeys.push(oldLeafKey)
    if (host.provisionalRetainedLeafKeys.size > 0) {
      host.provisionalRetainedLeafKeys.delete(oldLeafKey)
    }
    host.reconcileRemovedLeaf(oldLeafKey, oldLeaf, nextPtyIds, upsertedRecords, removedLeafKeySet)
  }
  return actuallyRemovedKeys
}

/** Rebuilds the PTY index when every bound leaf was visited, otherwise patches it; returns the index now installed. */
export function updateLeafPtyIndex(
  host: IncrementalWindowGraphHost,
  actuallyRemovedKeys: readonly string[],
  { upsertedRecords, previousLeafSnapshots }: CandidateLeafRecords,
  leavesAfter: LeavesByKey
): ReadonlyMap<string, readonly RuntimeLeafRecord[]> {
  const { graphDelta } = host
  if (host.dirtyPtyIds === null) {
    const ptyKeys = graphDelta.leavesOrderChanged
      ? orderUpsertedPtyKeys(upsertedRecords, leavesAfter, graphDelta, host.getLeafKey)
      : upsertedRecords.keys()
    const rebuiltLeavesByPtyId = buildLeafPtyIndexForKeys(ptyKeys, leavesAfter)
    host.setLeavesByPtyId(rebuiltLeavesByPtyId)
    return rebuiltLeavesByPtyId
  }
  patchLeafPtyIndex({
    leavesByPtyId: host.leavesByPtyId,
    actuallyRemovedKeys,
    upsertedRecords,
    previousLeafSnapshots,
    leavesAfter,
    graphDelta,
    getLeafKey: host.getLeafKey
  })
  return host.leavesByPtyId
}

/** The touched leaves with a PTY, which are all that needs settling; undefined when every bound leaf does. */
export function touchedLeavesToSettle(
  host: IncrementalWindowGraphHost,
  upsertedRecords: LeavesByKey,
  leavesAfter: LeavesByKey
): RuntimeLeafRecord[] | undefined {
  if (host.dirtyPtyIds === null || host.settleAllBoundLeaves) {
    return undefined
  }
  const settledLeaves: RuntimeLeafRecord[] = []
  for (const key of upsertedRecords.keys()) {
    const installed = leavesAfter.get(key)
    if (installed?.ptyId) {
      settledLeaves.push(installed)
    }
  }
  return settledLeaves
}
