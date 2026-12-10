// Incremental main-surface window graph installer (O(touched + bound leaves)).

import type {
  RuntimeRendererSyncWindowGraph,
  RuntimeSyncWindowGraph,
  RuntimeSyncedLeaf,
  RuntimeSyncedTab
} from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../terminal/records/runtime-terminal-state-records'
import type {
  CanonicalLeafEntry,
  WorkspaceLeafOrderScope
} from '../terminal/identity/leaf-record-patch'
import type { WorkspaceTabOrderScope } from '../terminal/identity/synced-tab-equality'
import type { ComposedGraphDelta } from '../terminal/surface/incremental-main-surface-composer'
import type { LeafRecordReuse } from './unchanged-leaf-record'
import * as windowGraphLeaves from './window-graph-stale-leaves'
import {
  buildLeafPtyIndexForKeys,
  collectIncrementalCandidateLeaves,
  orderUpsertedPtyKeys,
  summarizeTouchedLeafChanges
} from './incremental-window-graph-leaves'

export type InstalledWindowGraphActivityDelta = {
  anyTabMovedOrRemoved: boolean
  leafPtyChangedWorktrees: Set<string>
}

export type IncrementalWindowGraphHost = {
  windowId: number
  graph: RuntimeSyncWindowGraph
  rendererGraph: RuntimeSyncWindowGraph | RuntimeRendererSyncWindowGraph
  graphDelta: ComposedGraphDelta
  trackedMainOwned: ReadonlySet<string> | null
  isAuthoritativeGraphPublisher: boolean
  rendererGeneration: string | null | undefined
  getTabs: () => ReadonlyMap<string, Readonly<RuntimeSyncedTab>>
  getLeaves: () => ReadonlyMap<string, RuntimeLeafRecord>
  leavesByPtyId: ReadonlyMap<string, readonly RuntimeLeafRecord[]>
  ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>
  leafRecordReuse: LeafRecordReuse
  getLeafKey: (tabId: string, leafId: string) => string
  patchTabs: (
    upsertTabs: readonly RuntimeSyncedTab[],
    removedTabIds: readonly string[],
    canonicalTabs?: readonly RuntimeSyncedTab[] | (() => readonly RuntimeSyncedTab[]),
    workspaceScope?: WorkspaceTabOrderScope
  ) => boolean
  patchLeaves: (
    upserts: ReadonlyMap<string, RuntimeLeafRecord>,
    removedKeys: readonly string[],
    changedProcesslessLeaves: readonly string[] | null,
    canonicalLeaves?: readonly CanonicalLeafEntry[] | (() => readonly CanonicalLeafEntry[]),
    workspaceScope?: WorkspaceLeafOrderScope
  ) => boolean
  setLeavesByPtyId: (next: Map<string, RuntimeLeafRecord[]>) => void
  syncMobileSessionTabs: (
    mobileSessionResyncWorktrees: Set<string>,
    absorbedMobileAliases: Map<string, string[]>
  ) => Set<string>
  consumeWindowGraphMobileResync: (mobileSessionResyncWorktrees: Set<string>) => void
  captureRendererStatusBindings: (
    changedMobileWorktrees: Set<string>,
    boundStatusWorktrees: Set<string>
  ) => Map<string, string | null>
  nextTitleObservationSequence: () => number
  advanceGraphSequence: () => void
  graphSequence: () => number
  markPtyColdParked: (ptyId: string) => void
  clearPtyColdParked: (ptyId: string) => void
  isLeafRemountingLivePty: (ptyId: string, incomingPtyIds: Set<string>) => boolean
  captureMainOwnership: () => (worktreeId: string) => boolean
  graphLeafConnected: (ptyId: string | null, worktreeId: string, mainOwns: boolean) => boolean
  recordNonMainLeafPtyWorktree: (
    leaf: RuntimeSyncedLeaf,
    existing: RuntimeLeafRecord | undefined,
    existingPty: RuntimePtyWorktreeRecord | undefined
  ) => void
  retainOrInvalidateLeafHandle: (
    leafKey: string,
    nextLeaf: RuntimeLeafRecord,
    previousPtyId: string | null,
    ptyId: string | null,
    ptyGeneration: number
  ) => void
  reconcileRemovedLeaf: (
    oldLeafKey: string,
    oldLeaf: RuntimeLeafRecord,
    nextPtyIds: ReadonlySet<string>,
    upsertedRecords: ReadonlyMap<string, RuntimeLeafRecord>,
    removedLeafKeySet: ReadonlySet<string>
  ) => void
  pruneSleptLeafHandles: () => void
  followExportedPaneKeys: () => void
  reconcilePtyIncarnationHandles: () => void
  bumpGraphOnlyMobileChangedWorktrees: (
    visibleChangedWorktrees: Set<string>,
    changedMobileWorktrees: Set<string>
  ) => void
  finishInstalledGraph: (args: {
    mobileSessionResyncWorktrees: Set<string>
    absorbedMobileAliases: Map<string, string[]>
    changedMobileWorktrees: Set<string>
    boundStatusWorktrees: Set<string>
    rendererBindings: Map<string, string | null>
    previousLeafSnapshots: ReadonlyMap<string, RuntimeLeafRecord>
    invalidateOrchestrationReply: boolean
  }) => void
}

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
    host.getLeafKey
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
  for (const oldLeafKey of graphDelta.removedLeafKeys) {
    const oldLeaf = leavesBefore.get(oldLeafKey)
    if (!oldLeaf) {
      continue
    }
    previousLeafSnapshots.set(oldLeafKey, oldLeaf)
    actuallyRemovedKeys.push(oldLeafKey)
    host.reconcileRemovedLeaf(oldLeafKey, oldLeaf, nextPtyIds, upsertedRecords, removedLeafKeySet)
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
  if (leavesChanged) {
    const ptyKeys = graphDelta.leavesOrderChanged
      ? orderUpsertedPtyKeys(upsertedRecords, leavesAfter, graphDelta, host.getLeafKey)
      : upsertedRecords.keys()
    host.setLeavesByPtyId(buildLeafPtyIndexForKeys(ptyKeys, leavesAfter))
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
  host.finishInstalledGraph({
    mobileSessionResyncWorktrees,
    absorbedMobileAliases,
    changedMobileWorktrees,
    boundStatusWorktrees,
    rendererBindings,
    previousLeafSnapshots,
    invalidateOrchestrationReply: leavesChanged && orchestrationRelevantChanged
  })
  return {
    mobileSessionResyncWorktrees,
    activityDelta: { anyTabMovedOrRemoved, leafPtyChangedWorktrees }
  }
}
