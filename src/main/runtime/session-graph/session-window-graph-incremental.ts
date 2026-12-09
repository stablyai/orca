// Incremental window-graph install and shared post-install finalization for OrcaRuntimeWithSyncWindowGraph.

import { OrcaRuntimeWithSleptLeafHandles } from './slept-leaf-handles'
import {
  HEADLESS_RUNTIME_WINDOW_ID,
  type RuntimeRendererSyncWindowGraph,
  type RuntimeSyncWindowGraph
} from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeLeafRecord } from '../terminal/records/runtime-terminal-state-records'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import { startedMainTerminalSurfaces } from '../terminal/surface/main-terminal-surfaces'
import type { ComposedGraphDelta } from '../terminal/surface/incremental-main-surface-composer'
import {
  applyIncrementalWindowGraphInstall,
  type InstalledWindowGraphActivityDelta
} from './incremental-window-graph-install'
import { reconcileRemovedWindowGraphLeaf } from './incremental-window-graph-leaves'
import { LeafRecordReuse } from './unchanged-leaf-record'
import * as windowGraphLeaves from './window-graph-stale-leaves'

type Graph = RuntimeSyncWindowGraph

export abstract class OrcaRuntimeWithIncrementalWindowGraph extends OrcaRuntimeWithSleptLeafHandles {
  protected readonly leafRecordReuse = new LeafRecordReuse()
  protected lastInstalledGraphToken: symbol | null = null
  protected lastInstalledGraphStructureVersion = -1
  protected lastInstallActivityDelta: InstalledWindowGraphActivityDelta | null = null

  protected finishInstalledWindowGraph(args: {
    windowId: number
    graph: Graph
    rendererGraph: Graph | RuntimeRendererSyncWindowGraph
    isAuthoritativeGraphPublisher: boolean
    rendererGeneration: ReturnType<OrcaRuntimeWithIncrementalWindowGraph['admitWindowPublisher']>
    scopedTitleAuthority: ReturnType<
      OrcaRuntimeWithIncrementalWindowGraph['beginScopedSessionTitleAuthority']
    >
    previousTitleAuthority: ReturnType<
      OrcaRuntimeWithIncrementalWindowGraph['captureSessionTitleAuthority']
    > | null
    mobileSessionResyncWorktrees: Set<string>
    absorbedMobileAliases: Map<string, string[]>
    changedMobileWorktrees: Set<string>
    boundStatusWorktrees: Set<string>
    rendererBindings: Map<string, string | null>
    previousLeaves: ReadonlyMap<string, RuntimeLeafRecord>
    graphWasReady: boolean
    invalidateOrchestrationReply: boolean
  }): void {
    const {
      windowId,
      graph,
      rendererGraph,
      isAuthoritativeGraphPublisher,
      rendererGeneration,
      scopedTitleAuthority,
      previousTitleAuthority,
      mobileSessionResyncWorktrees,
      absorbedMobileAliases,
      changedMobileWorktrees,
      boundStatusWorktrees,
      rendererBindings,
      previousLeaves,
      graphWasReady,
      invalidateOrchestrationReply
    } = args
    this.markGraphReady(windowId)
    if (
      isAuthoritativeGraphPublisher &&
      (windowId === HEADLESS_RUNTIME_WINDOW_ID || graph.mobileSessionTabs !== undefined)
    ) {
      if (mobileSessionResyncWorktrees.size === 0) {
        this.markSessionTabsInventoryPublished()
      } else {
        this.sessionTabsInventoryPublicationEpoch = null
      }
    }
    const statusEpoch = this.recordWindowGenerationAndStatusEpoch(
      windowId,
      isAuthoritativeGraphPublisher,
      rendererGeneration
    )
    if (typeof statusEpoch === 'string') {
      this.reconcileRendererStatusMembership(
        windowId,
        statusEpoch,
        isAuthoritativeGraphPublisher,
        rendererGraph,
        rendererBindings,
        changedMobileWorktrees,
        boundStatusWorktrees
      )
    }
    if (scopedTitleAuthority) {
      scopedTitleAuthority.republish(changedMobileWorktrees)
    } else if (previousTitleAuthority) {
      this.republishSessionTitleAuthorityChanges(previousTitleAuthority, changedMobileWorktrees)
    }
    if (absorbedMobileAliases.size > 0) {
      this.emitAbsorbedMobileSessionAliases(absorbedMobileAliases, changedMobileWorktrees)
    }
    for (const worktreeId of changedMobileWorktrees) {
      if (this.mobileSessionTabsByWorktree.has(worktreeId)) {
        this.scheduleMobileSessionTabsChanged(worktreeId)
      }
    }
    windowGraphLeaves.settleInstalledWindowGraphLeaves({
      leavesByPtyId: this.leavesByPtyId,
      getLeafKey: (tabId, leafId) => this.getLeafKey(tabId, leafId),
      previousLeaves,
      graphWasReady,
      hasOrchestrationDb: Boolean(this._orchestrationDb),
      hasDispatchContexts: Boolean(this._orchestrationDb?.hasAnyDispatchContexts()),
      adoptPreAllocatedHandle: (leaf) => this.adoptPreAllocatedHandle(leaf),
      issueHandle: (leaf) => this.issueHandle(leaf),
      deliverPendingMessagesForPty: (ptyId) => this.deliverPendingMessagesForPty(ptyId)
    })
    Array.from(this.graphSyncCallbacks).forEach((cb) => cb())
    if (invalidateOrchestrationReply) {
      this.agentProjections.orchestrationReply.invalidate()
    }
  }

  /** Applies an incremental main-surface graph delta in O(touched + bound leaves), returning null to fall back. */
  protected tryInstallWindowGraphIncremental(args: {
    windowId: number
    graph: Graph
    rendererGraph: Graph | RuntimeRendererSyncWindowGraph
    graphDelta: ComposedGraphDelta | null
    trackedMainOwned: ReadonlySet<string> | null
    rendererGeneration: ReturnType<OrcaRuntimeWithIncrementalWindowGraph['admitWindowPublisher']>
    scopedTitleAuthority: ReturnType<
      OrcaRuntimeWithIncrementalWindowGraph['beginScopedSessionTitleAuthority']
    >
    previousTitleAuthority: ReturnType<
      OrcaRuntimeWithIncrementalWindowGraph['captureSessionTitleAuthority']
    > | null
  }): Set<string> | null {
    const {
      windowId,
      graph,
      rendererGraph,
      graphDelta,
      rendererGeneration,
      scopedTitleAuthority,
      previousTitleAuthority
    } = args
    let { trackedMainOwned } = args
    if (
      !ORCA_LAYOUT_OWNER_IS_MAIN ||
      graphDelta === null ||
      !graphDelta.incremental ||
      this.lastInstalledGraphToken === null ||
      this.lastInstalledGraphToken !== graphDelta.fromToken ||
      this.lastInstalledGraphStructureVersion !== this.terminalIdentity.graphStructureVersion ||
      this.graphStatus !== 'ready' ||
      windowId === HEADLESS_RUNTIME_WINDOW_ID ||
      this.detachedPreAllocatedLeaves.size > 0 ||
      trackedMainOwned !== graphDelta.mainWorktreeIds
    ) {
      return null
    }
    const isAuthoritativeGraphPublisher = windowId === this.authoritativeWindowId
    const applied = applyIncrementalWindowGraphInstall({
      windowId,
      graph,
      rendererGraph,
      graphDelta,
      trackedMainOwned,
      isAuthoritativeGraphPublisher,
      rendererGeneration,
      getTabs: () => this.tabs,
      getLeaves: () => this.leaves,
      leavesByPtyId: this.leavesByPtyId,
      ptysById: this.ptysById,
      leafRecordReuse: this.leafRecordReuse,
      getLeafKey: (tabId, leafId) => this.getLeafKey(tabId, leafId),
      patchTabs: (upsertTabs, removedTabIds, canonicalTabs, workspaceScope) =>
        this.terminalIdentity.patchTabs(upsertTabs, removedTabIds, canonicalTabs, workspaceScope),
      patchLeaves: (upserts, removedKeys, processless, canonicalLeaves, workspaceScope) =>
        this.terminalIdentity.patchLeaves(
          upserts,
          removedKeys,
          processless,
          canonicalLeaves,
          workspaceScope
        ),
      setLeavesByPtyId: (next) => {
        this.leavesByPtyId = next
      },
      syncMobileSessionTabs: (resyncWorktrees, absorbedAliases) =>
        this.syncMobileSessionTabs(
          graph.mobileSessionTabs,
          graph.unchangedMobileSessionWorktrees,
          resyncWorktrees,
          rendererGeneration,
          rendererGraph.mobileSessionTabs,
          scopedTitleAuthority?.record,
          absorbedAliases,
          windowId
        ),
      consumeWindowGraphMobileResync: (resyncWorktrees) =>
        this.consumeWindowGraphMobileResync(windowId, graph.mobileSessionTabs, resyncWorktrees),
      captureRendererStatusBindings: (changedMobileWorktrees, boundStatusWorktrees) =>
        this.captureRendererStatusBindings(
          rendererGraph,
          changedMobileWorktrees,
          boundStatusWorktrees
        ),
      nextTitleObservationSequence: () => this.nextTitleObservationSequence(),
      advanceGraphSequence: () => this.terminalIdentity.advanceGraphSequence(),
      graphSequence: () => this.graphSequence,
      markPtyColdParked: (ptyId) =>
        this.orchestrationMailboxPointerDelivery.markPtyColdParked(ptyId),
      clearPtyColdParked: (ptyId) =>
        this.orchestrationMailboxPointerDelivery.clearPtyColdParked(ptyId),
      isLeafRemountingLivePty: (id, incoming) => this.isLeafRemountingLivePty(id, incoming),
      captureMainOwnership: () => this.captureMainOwnership(),
      graphLeafConnected: (ptyId, worktreeId, owns) =>
        this.graphLeafConnected(ptyId, worktreeId, owns),
      recordNonMainLeafPtyWorktree: (leaf, existing, existingPty) => {
        if (!leaf.ptyId) {
          return
        }
        this.recordPtyWorktree(
          leaf.ptyId,
          leaf.worktreeId,
          windowGraphLeaves.buildNonMainLeafPtyRecordUpdate({
            leaf,
            existing,
            existingPty,
            paneKey: this.makeRuntimePaneKey(leaf),
            graphSequence: this.graphSequence
          })
        )
        trackedMainOwned = windowGraphLeaves.trackMainOwnershipShift(
          scopedTitleAuthority,
          trackedMainOwned,
          startedMainTerminalSurfaces(this)?.ownedWorkspaces() ?? null
        )
      },
      retainOrInvalidateLeafHandle: (leafKey, nextLeaf, previousPtyId, ptyId, ptyGeneration) => {
        if (!this.retainLeafHandle(nextLeaf, previousPtyId, ptyId, ptyGeneration)) {
          this.invalidateLeafHandle(leafKey)
        }
      },
      reconcileRemovedLeaf: (oldLeafKey, oldLeaf, nextPtyIds, upsertedRecords, removedSet) =>
        reconcileRemovedWindowGraphLeaf({
          oldLeafKey,
          oldLeaf,
          nextPtyIds,
          markPtyColdParked: (ptyId) =>
            this.orchestrationMailboxPointerDelivery.markPtyColdParked(ptyId),
          getIncarnationHandle: (ptyId) => this.handleByPtyIncarnation.get(ptyId),
          getHandleByPtyId: (ptyId) => this.handleByPtyId.get(ptyId),
          getHandleByLeafKey: (leafKey) => this.handleByLeafKey.get(leafKey),
          onProcesslessLeafDropped: this.leafRecordReuse.noteProcesslessChange,
          unbindLeaf: (leafKey) => this.terminalIdentity.unbindLeaf(leafKey),
          carrySleptLeafHandle: (leafKey) =>
            this.carrySleptLeafHandleIncremental(leafKey, upsertedRecords, removedSet),
          invalidateLeafHandle: (leafKey) => this.invalidateLeafHandle(leafKey)
        }),
      pruneSleptLeafHandles: () => this.pruneSleptLeafHandles(),
      followExportedPaneKeys: () => this.followExportedPaneKeys(),
      reconcilePtyIncarnationHandles: () => this.reconcilePtyIncarnationHandles(),
      bumpGraphOnlyMobileChangedWorktrees: (visibleChanged, changedMobile) =>
        windowGraphLeaves.bumpGraphOnlyMobileChangedWorktrees(
          visibleChanged,
          changedMobile,
          this.mobileSessionTabsByWorktree,
          (worktreeId, stored) => this.bumpMobileSessionSnapshotVersion(worktreeId, stored)
        ),
      finishInstalledGraph: (finishArgs) =>
        this.finishInstalledWindowGraph({
          windowId,
          graph,
          rendererGraph,
          isAuthoritativeGraphPublisher,
          rendererGeneration,
          scopedTitleAuthority,
          previousTitleAuthority,
          mobileSessionResyncWorktrees: finishArgs.mobileSessionResyncWorktrees,
          absorbedMobileAliases: finishArgs.absorbedMobileAliases,
          changedMobileWorktrees: finishArgs.changedMobileWorktrees,
          boundStatusWorktrees: finishArgs.boundStatusWorktrees,
          rendererBindings: finishArgs.rendererBindings,
          previousLeaves: finishArgs.previousLeafSnapshots,
          graphWasReady: true,
          invalidateOrchestrationReply: finishArgs.invalidateOrchestrationReply
        })
    })
    if (!applied) {
      return null
    }
    this.lastInstalledGraphToken = graphDelta.toToken
    this.lastInstalledGraphStructureVersion = this.terminalIdentity.graphStructureVersion
    this.lastInstallActivityDelta = applied.activityDelta
    return applied.mobileSessionResyncWorktrees
  }
}
