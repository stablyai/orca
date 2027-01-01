// Incremental main-surface window graph installer (O(touched + dirty-PTY leaves)).

import { isMainLayoutCacheOracleEnabled } from '../../persistence/terminal-topology/layout-cache-oracle-gate'
import {
  incomingPtyIdsReader,
  recordCandidateLeaves,
  releaseRemovedLeaves,
  touchedLeavesToSettle,
  updateLeafPtyIndex
} from './incremental-window-graph-leaf-install'
import { verifyIncrementalInstallAgainstFullWalk } from './incremental-window-graph-oracle'
import { collectTouchedTabChanges, snapshotTouchedTabs } from './incremental-window-graph-tabs'
import {
  collectIncrementalCandidateLeaves,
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

  const previousTouchedTabs = snapshotTouchedTabs(graphDelta, host.getTabs)
  if (
    host.patchTabs(
      graphDelta.upsertTabs,
      graphDelta.removedTabIds,
      graphDelta.tabsOrderChanged ? graphDelta.getCanonicalTabs : undefined,
      graphDelta.singleWorkspaceTabScope
    )
  ) {
    anyTabMovedOrRemoved = collectTouchedTabChanges(
      graphDelta,
      previousTouchedTabs,
      host.getTabs(),
      visibleChangedWorktrees
    )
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

  const getIncomingPtyIds = incomingPtyIdsReader(graphDelta)
  const recorded = recordCandidateLeaves(host, candidateLeaves, graphSyncedAt, getIncomingPtyIds)
  const { previousLeafSnapshots, upsertedRecords } = recorded
  const actuallyRemovedKeys = releaseRemovedLeaves(host, removedLeafKeySet, recorded)

  const leavesChanged = host.patchLeaves(
    upsertedRecords,
    actuallyRemovedKeys,
    host.leafRecordReuse.takeProcesslessChanges(),
    graphDelta.leavesOrderChanged ? graphDelta.getCanonicalLeaves : undefined,
    graphDelta.singleWorkspaceLeafScope
  )
  const leavesAfter = host.getLeaves()
  host.leafRecordReuse.settle(upsertedRecords, leavesAfter)
  const leavesByPtyId = leavesChanged
    ? updateLeafPtyIndex(host, actuallyRemovedKeys, recorded, leavesAfter)
    : host.leavesByPtyId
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
      owns: recorded.owns,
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
  host.finishInstalledGraph({
    mobileSessionResyncWorktrees,
    absorbedMobileAliases,
    changedMobileWorktrees,
    boundStatusWorktrees,
    rendererBindings,
    previousLeafSnapshots,
    settledLeaves: touchedLeavesToSettle(host, upsertedRecords, leavesAfter),
    invalidateOrchestrationReply: leavesChanged && orchestrationRelevantChanged
  })
  return {
    mobileSessionResyncWorktrees,
    activityDelta: { anyTabMovedOrRemoved, leafPtyChangedWorktrees }
  }
}
