// Incremental window-graph install and shared post-install finalization for OrcaRuntimeWithSyncWindowGraph.

import { OrcaRuntimeWithSleptLeafHandles } from './slept-leaf-handles'
import {
  HEADLESS_RUNTIME_WINDOW_ID,
  type RuntimeRendererSyncWindowGraph,
  type RuntimeSyncWindowGraph
} from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { startedMainTerminalSurfaces } from '../terminal/surface/main-terminal-surfaces'
import { DirtyPtyTracker } from '../terminal/surface/dirty-pty-tracker'
import type { ComposedGraphDelta } from '../terminal/surface/incremental-main-surface-composer'
import {
  applyIncrementalWindowGraphInstall,
  type InstalledWindowGraphActivityDelta
} from './incremental-window-graph-install'
import type { FinishInstalledWindowGraphArgs } from './incremental-window-graph-host'
import { reconcileRemovedWindowGraphLeaf } from './incremental-window-graph-leaves'
import { LeafRecordReuse } from './unchanged-leaf-record'
import * as windowGraphLeaves from './window-graph-stale-leaves'

type Graph = RuntimeSyncWindowGraph

export abstract class OrcaRuntimeWithIncrementalWindowGraph extends OrcaRuntimeWithSleptLeafHandles {
  protected readonly leafRecordReuse = new LeafRecordReuse()
  protected lastInstalledGraphToken: symbol | null = null
  protected lastInstalledGraphStructureVersion = -1
  protected lastInstallActivityDelta: InstalledWindowGraphActivityDelta | null = null
  private readonly dirtyInstallPtys = new DirtyPtyTracker(true)
  protected readonly provisionalRetainedLeafKeys = new Set<string>()
  private dirtyInstallPtySubscribed = false
  private lastInstalledAuthoritativeWindowId: number | null = null
  private hadDispatchContextsOnLastInstall = false

  private ensureDirtyInstallPtySubscription(): void {
    if (this.dirtyInstallPtySubscribed) {
      return
    }
    this.dirtyInstallPtySubscribed = true
    this.dirtyInstallPtys.markAll()
    this.terminalIdentity.handleTouches.listenPty(this.dirtyInstallPtys.mark)
    this.terminalIdentity.handleTouches.listenInstallPty(this.dirtyInstallPtys.mark)
  }

  protected beginFullWindowGraphInstall(): void {
    this.ensureDirtyInstallPtySubscription()
    this.dirtyInstallPtys.reset()
    this.provisionalRetainedLeafKeys.clear()
    this.lastInstalledAuthoritativeWindowId = this.authoritativeWindowId
    this.hadDispatchContextsOnLastInstall = Boolean(this._orchestrationDb?.hasAnyDispatchContexts())
  }

  protected finishInstalledWindowGraph(
    args: FinishInstalledWindowGraphArgs<
      ReturnType<OrcaRuntimeWithIncrementalWindowGraph['admitWindowPublisher']>,
      ReturnType<OrcaRuntimeWithIncrementalWindowGraph['beginScopedSessionTitleAuthority']>,
      ReturnType<OrcaRuntimeWithIncrementalWindowGraph['captureSessionTitleAuthority']> | null
    >
  ): void {
    this.markGraphReady(args.windowId)
    if (args.graphWasReloading) {
      // Remote clients may discard repo snapshots while the graph is unavailable.
      this.notifyReposChangedForRemoteClients()
    }
    if (
      args.isAuthoritativeGraphPublisher &&
      (args.windowId === HEADLESS_RUNTIME_WINDOW_ID || args.graph.mobileSessionTabs !== undefined)
    ) {
      if (args.mobileSessionResyncWorktrees.size === 0) {
        this.markSessionTabsInventoryPublished()
      } else {
        this.sessionTabsInventoryPublicationEpoch = null
      }
    }
    const statusEpoch = this.recordWindowGenerationAndStatusEpoch(
      args.windowId,
      args.isAuthoritativeGraphPublisher,
      args.rendererGeneration
    )
    if (typeof statusEpoch === 'string') {
      this.reconcileRendererStatusMembership(
        args.windowId,
        statusEpoch,
        args.isAuthoritativeGraphPublisher,
        args.rendererGraph,
        args.rendererBindings,
        args.changedMobileWorktrees,
        args.boundStatusWorktrees
      )
    }
    if (args.scopedTitleAuthority) {
      args.scopedTitleAuthority.republish(args.changedMobileWorktrees)
    } else if (args.previousTitleAuthority) {
      this.republishSessionTitleAuthorityChanges(
        args.previousTitleAuthority,
        args.changedMobileWorktrees
      )
    }
    if (args.absorbedMobileAliases.size > 0) {
      this.emitAbsorbedMobileSessionAliases(args.absorbedMobileAliases, args.changedMobileWorktrees)
    }
    for (const worktreeId of args.changedMobileWorktrees) {
      if (this.mobileSessionTabsByWorktree.has(worktreeId)) {
        this.scheduleMobileSessionTabsChanged(worktreeId)
      }
    }
    windowGraphLeaves.settleInstalledWindowGraphLeaves({
      leavesByPtyId: this.leavesByPtyId,
      settledLeaves: args.settledLeaves,
      getLeafKey: (tabId, leafId) => this.getLeafKey(tabId, leafId),
      previousLeaves: args.previousLeaves,
      graphWasReady: args.graphWasReady,
      hasOrchestrationDb: Boolean(this._orchestrationDb),
      hasDispatchContexts: Boolean(this._orchestrationDb?.hasAnyDispatchContexts()),
      adoptPreAllocatedHandle: (leaf) => this.adoptPreAllocatedHandle(leaf),
      issueHandle: (leaf) => this.issueHandle(leaf),
      deliverPendingMessagesForPty: (ptyId) => this.deliverPendingMessagesForPty(ptyId)
    })
    Array.from(this.graphSyncCallbacks).forEach((cb) => cb())
    if (args.invalidateOrchestrationReply) {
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
    const { windowId, graph, rendererGraph, graphDelta, rendererGeneration } = args
    const { scopedTitleAuthority, previousTitleAuthority } = args
    let { trackedMainOwned } = args
    if (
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
    this.ensureDirtyInstallPtySubscription()
    const isAuthoritativeGraphPublisher = windowId === this.authoritativeWindowId
    const hasDispatchContexts = Boolean(this._orchestrationDb?.hasAnyDispatchContexts())
    const takenDirtyPtyIds = this.dirtyInstallPtys.take()
    const dirtyPtyIds =
      this.lastInstalledAuthoritativeWindowId !== this.authoritativeWindowId
        ? null
        : takenDirtyPtyIds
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
      dirtyPtyIds,
      provisionalRetainedLeafKeys: this.provisionalRetainedLeafKeys,
      settleAllBoundLeaves: hasDispatchContexts && !this.hadDispatchContextsOnLastInstall,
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
          settledLeaves: finishArgs.settledLeaves,
          graphWasReady: true,
          invalidateOrchestrationReply: finishArgs.invalidateOrchestrationReply
        })
    })
    if (!applied) {
      this.dirtyInstallPtys.markAll()
      return null
    }
    this.lastInstalledGraphToken = graphDelta.toToken
    this.lastInstalledGraphStructureVersion = this.terminalIdentity.graphStructureVersion
    this.lastInstalledAuthoritativeWindowId = this.authoritativeWindowId
    this.hadDispatchContextsOnLastInstall = hasDispatchContexts
    this.lastInstallActivityDelta = applied.activityDelta
    return applied.mobileSessionResyncWorktrees
  }
}
