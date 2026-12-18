// Incremental main-surface window graph installer (O(touched + dirty-PTY leaves)).

import type { RuntimeSyncedTab } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeLeafRecord } from '../terminal/records/runtime-terminal-state-records'
import { isMainLayoutCacheOracleEnabled } from '../terminal/surface/layout-cache-oracle-gate'
import * as windowGraphLeaves from './window-graph-stale-leaves'
import { addSurvivingRemovedPtyIds, patchLeafPtyIndex } from './incremental-leaf-pty-index'
import { verifyIncrementalInstallAgainstFullWalk } from './incremental-window-graph-oracle'
import {
  buildLeafPtyIndexForKeys,
  collectIncrementalCandidateLeaves,
  orderUpsertedPtyKeys,
  summarizeTouchedLeafChanges
} from './incremental-window-graph-leaves'
import type {
  IncrementalWindowGraphHost,
  InstalledWindowGraphActivityDelta
} from './incremental-window-graph-host'

export type { IncrementalWindowGraphHost, InstalledWindowGraphActivityDelta }

/** Applies a ComposedGraphDelta to runtime state without scanning untouched tabs or leaves. */
export function applyIncrementalWindowGraphInstall(host: IncrementalWindowGraphHost): {
  mobileSessionResyncWorktrees: Set<string>
  activityDelta: InstalledWindowGraphActivityDelta
} | null {
  const { graphDelta } = host
  const removedLeafKeySet = new Set(graphDelta.removedLeafKeys)
  const candidateLeaves = collectIncrementalCandidateLeaves(
    graphDelta,
    host.leavesByPtyId,
    removedLeafKeySet,
    host.leafRecordReuse,
    host.getLeafKey,
    host.dirtyPtyIds,
    host.provisionalRetainedLeafKeys
  )
  if (!candidateLeaves) {
    return null
  }

  const visibleChangedWorktrees = new Set<string>()
  const leafPtyChangedWorktrees = new Set<string>()
  let anyTabMovedOrRemoved = false

  const previousTouchedTabs = new Map<string, Readonly<RuntimeSyncedTab> | undefined>()
  const tabsBefore = host.getTabs()
  for (const tabId of graphDelta.removedTabIds) {
    previousTouchedTabs.set(tabId, tabsBefore.get(tabId))
  }
  for (const tab of graphDelta.upsertTabs) {
    if (!previousTouchedTabs.has(tab.tabId)) {
      previousTouchedTabs.set(tab.tabId, tabsBefore.get(tab.tabId))
    }
  }
  if (
    host.patchTabs(
      graphDelta.upsertTabs,
      graphDelta.removedTabIds,
      graphDelta.tabsOrderChanged ? graphDelta.getCanonicalTabs : undefined,
      graphDelta.singleWorkspaceTabScope
    )
  ) {
    const tabsAfter = host.getTabs()
    for (const tabId of graphDelta.removedTabIds) {
      const prev = previousTouchedTabs.get(tabId)
      if (prev) {
        visibleChangedWorktrees.add(prev.worktreeId)
        anyTabMovedOrRemoved = true
      }
    }
    for (const tab of graphDelta.upsertTabs) {
      const prev = previousTouchedTabs.get(tab.tabId)
      const current = tabsAfter.get(tab.tabId)
      if (!prev && current) {
        visibleChangedWorktrees.add(current.worktreeId)
        anyTabMovedOrRemoved = true
      } else if (prev && current && prev !== current) {
        if (prev.title !== current.title) {
          visibleChangedWorktrees.add(current.worktreeId)
        }
        if (prev.worktreeId !== current.worktreeId) {
          anyTabMovedOrRemoved = true
        }
      }
    }
  }

  const mobileSessionResyncWorktrees = new Set<string>()
  const absorbedMobileAliases = new Map<string, string[]>()
  const changedMobileWorktrees = host.syncMobileSessionTabs(
    mobileSessionResyncWorktrees,
    absorbedMobileAliases
  )
  host.consumeWindowGraphMobileResync(mobileSessionResyncWorktrees)

  const boundStatusWorktrees = new Set<string>()
  const rendererBindings = host.captureRendererStatusBindings(
    changedMobileWorktrees,
    boundStatusWorktrees
  )
  const graphSyncedAt = host.nextTitleObservationSequence()
  host.advanceGraphSequence()

  let incomingPtyIdsCache: Set<string> | null = null
  const getIncomingPtyIds = (): Set<string> => {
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
          host.isLeafRemountingLivePty(id, getIncomingPtyIds())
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

  const actuallyRemovedKeys: string[] = []
  if (graphDelta.removedLeafKeys.length > 0) {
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
  }

  const leavesChanged = host.patchLeaves(
    upsertedRecords,
    actuallyRemovedKeys,
    host.leafRecordReuse.takeProcesslessChanges(),
    graphDelta.leavesOrderChanged ? graphDelta.getCanonicalLeaves : undefined,
    graphDelta.singleWorkspaceLeafScope
  )
  const leavesAfter = host.getLeaves()
  host.leafRecordReuse.settle(upsertedRecords, leavesAfter)
  host.pruneSleptLeafHandles()
  let leavesByPtyId: ReadonlyMap<string, readonly RuntimeLeafRecord[]> = host.leavesByPtyId
  if (leavesChanged) {
    if (host.dirtyPtyIds === null) {
      const ptyKeys = graphDelta.leavesOrderChanged
        ? orderUpsertedPtyKeys(upsertedRecords, leavesAfter, graphDelta, host.getLeafKey)
        : upsertedRecords.keys()
      const rebuiltLeavesByPtyId = buildLeafPtyIndexForKeys(ptyKeys, leavesAfter)
      leavesByPtyId = rebuiltLeavesByPtyId
      host.setLeavesByPtyId(rebuiltLeavesByPtyId)
    } else {
      patchLeafPtyIndex({
        leavesByPtyId: host.leavesByPtyId,
        actuallyRemovedKeys,
        upsertedRecords,
        previousLeafSnapshots,
        leavesAfter,
        graphDelta,
        getLeafKey: host.getLeafKey
      })
    }
  }
  if (
    (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
    leavesAfter.size <= 256 &&
    isMainLayoutCacheOracleEnabled()
  ) {
    verifyIncrementalInstallAgainstFullWalk({
      graphDelta,
      candidateLeaves,
      removedLeafKeySet,
      leavesAfter,
      actualLeavesByPtyId: leavesByPtyId,
      ptysById: host.ptysById,
      owns,
      graphLeafConnected: host.graphLeafConnected,
      isLeafRemountingLivePty: host.isLeafRemountingLivePty,
      getIncomingPtyIds,
      getLeafKey: host.getLeafKey,
      graphSyncedAt
    })
  }
  host.followExportedPaneKeys()
  host.reconcilePtyIncarnationHandles()

  const orchestrationRelevantChanged = leavesChanged
    ? summarizeTouchedLeafChanges({
        actuallyRemovedKeys,
        upsertedKeys: upsertedRecords.keys(),
        previousLeafSnapshots,
        installedLeaves: leavesAfter,
        visibleChangedWorktrees,
        leafPtyChangedWorktrees
      })
    : actuallyRemovedKeys.length > 0

  if (visibleChangedWorktrees.size > 0) {
    host.bumpGraphOnlyMobileChangedWorktrees(visibleChangedWorktrees, changedMobileWorktrees)
  }
  let settledLeaves: RuntimeLeafRecord[] | undefined
  if (host.dirtyPtyIds !== null && !host.settleAllBoundLeaves) {
    settledLeaves = []
    for (const key of upsertedRecords.keys()) {
      const installed = leavesAfter.get(key)
      if (installed?.ptyId) {
        settledLeaves.push(installed)
      }
    }
  }
  host.finishInstalledGraph({
    mobileSessionResyncWorktrees,
    absorbedMobileAliases,
    changedMobileWorktrees,
    boundStatusWorktrees,
    rendererBindings,
    previousLeafSnapshots,
    settledLeaves,
    invalidateOrchestrationReply: leavesChanged && orchestrationRelevantChanged
  })
  return {
    mobileSessionResyncWorktrees,
    activityDelta: { anyTabMovedOrRemoved, leafPtyChangedWorktrees }
  }
}
