import { visibleGraphChangedWorktrees } from './visible-graph-changed-worktrees'
import { OrcaRuntimeWithIncrementalWindowGraph } from './session-window-graph-incremental'
import {
  HEADLESS_RUNTIME_WINDOW_ID,
  type RuntimeRendererSyncWindowGraph,
  type RuntimeSyncWindowGraph,
  type RuntimeSyncWindowGraphResult
} from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { assertUniqueRuntimeGraphTabIds } from './runtime-graph-tab-ids'
import { isTerminalLeafId, makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import type { RuntimeLeafRecord } from '../terminal/records/runtime-terminal-state-records'
import { recordLayoutFallback } from '../../../shared/workspace-layout/layout-fallback-counters'
import { startedMainTerminalSurfaces } from '../terminal/surface/main-terminal-surfaces'
import { composedGraphDeltaOf } from '../terminal/surface/incremental-main-surface-composer'
import { keepDetachedPreAllocatedLeaves } from './detached-pre-allocated-leaves'
import { assertBrowserPageInventoryFrames } from '../session-tabs/inventory/mobile-session-inventory-base'
import { haveOrchestrationRelevantLeavesChanged } from './sync-leaf-record'
import * as windowGraphLeaves from './window-graph-stale-leaves'

type Graph = RuntimeSyncWindowGraph

export abstract class OrcaRuntimeWithSyncWindowGraph extends OrcaRuntimeWithIncrementalWindowGraph {
  /** Main's panes in place of the window's (session-tabs-inventory.ts). */
  protected abstract withMainSurfaces(
    windowId: number,
    graph: Graph,
    republishedByMain?: boolean
  ): Graph
  declare protected terminalGroupGridSizes?: RuntimeSyncWindowGraph['terminalGroupGridSizes']
  declare protected singleGroupWorkspaceGridSize?: RuntimeSyncWindowGraph['singleGroupWorkspaceGridSize']

  /** A serve or orcad host: no owner window here ever answers a card. */
  servesWithoutWindow = (): boolean => this.servesHeadlessGraph
  private headlessGraphIsDesktopPlaceholder = false

  async syncWindowGraph(
    windowId: number,
    graph: RuntimeSyncWindowGraph | RuntimeRendererSyncWindowGraph,
    options?: { includeAgentSenders?: boolean; permanentHeadless?: boolean }
  ): Promise<RuntimeSyncWindowGraphResult> {
    return this.installWindowGraph(windowId, graph, options)()
  }

  /** Installs the graph; the returned reply reads state as of the call. Main's own republish
   *  answers no one, so it never builds one. */
  protected installWindowGraph(
    windowId: number,
    graph: RuntimeSyncWindowGraph | RuntimeRendererSyncWindowGraph,
    options?: {
      includeAgentSenders?: boolean
      republishedByMain?: boolean
      permanentHeadless?: boolean
    }
  ): () => RuntimeSyncWindowGraphResult | Promise<RuntimeSyncWindowGraphResult> {
    // Reject duplicate bare tab ids before mutating authority/state or indexes could route PTYs to the wrong worktree.
    assertUniqueRuntimeGraphTabIds(graph.tabs)
    assertBrowserPageInventoryFrames(graph.mobileSessionTabs)
    const rendererGeneration = this.admitWindowPublisher(windowId, graph)
    const scopedTitleAuthority = this.sessionTitles.beginScoped(windowId, rendererGeneration)
    const previousTitleAuthority = scopedTitleAuthority ? null : this.sessionTitles.capture()
    const rendererGraph = graph
    if (windowId === HEADLESS_RUNTIME_WINDOW_ID) {
      this.headlessGraphFallbackAvailable = true
      if (options?.permanentHeadless === false) {
        this.headlessGraphIsDesktopPlaceholder = true
      } else if (!this.headlessGraphIsDesktopPlaceholder) {
        this.servesHeadlessGraph = true
      }
      this.rendererGeneration = null
    }
    const previousActiveScoped = this.activeScopedTitleAuthority
    this.lastInstallActivityDelta = null

    this.activeScopedTitleAuthority = scopedTitleAuthority

    let mobileSessionResyncWorktrees: Set<string>
    try {
      graph = this.withMainSurfaces(windowId, graph, options?.republishedByMain)
      let trackedMainOwned = startedMainTerminalSurfaces(this)?.ownedWorkspaces() ?? null

      const grids = this.syncWindowGraphGrids(windowId, graph, options?.republishedByMain)
      if (grids) {
        this.terminalGroupGridSizes = grids.terminalGroupGridSizes
        this.singleGroupWorkspaceGridSize = grids.singleGroupWorkspaceGridSize
      }
      const graphDelta = composedGraphDeltaOf(graph)
      const incrementalResult = this.tryInstallWindowGraphIncremental({
        windowId,
        graph,
        rendererGraph,
        graphDelta,
        trackedMainOwned,
        rendererGeneration,
        scopedTitleAuthority,
        previousTitleAuthority
      })
      if (incrementalResult !== null) {
        mobileSessionResyncWorktrees = incrementalResult
      } else {
        this.beginFullWindowGraphInstall()
        const { tabs: previousTabs, leaves: previousLeaves } = this
        const graphWasReady = this.graphStatus === 'ready'
        this.terminalIdentity.replaceTabs(graph.tabs)
        const lifecycleLeaves = this.sessionSurfaceMembership.fenceLeaves(graph.leaves)
        const isAuthoritativeGraphPublisher = windowId === this.authoritativeWindowId
        mobileSessionResyncWorktrees = new Set<string>()
        const absorbedMobileAliases = new Map<string, string[]>()
        const changedMobileWorktrees = this.syncMobileSessionTabs(
          graph.mobileSessionTabs,
          graph.unchangedMobileSessionWorktrees,
          mobileSessionResyncWorktrees,
          rendererGeneration,
          rendererGraph.mobileSessionTabs,
          scopedTitleAuthority?.record,
          absorbedMobileAliases,
          windowId
        )
        this.consumeWindowGraphMobileResync(
          windowId,
          graph.mobileSessionTabs,
          mobileSessionResyncWorktrees
        )
        const nextLeaves = new Map<string, RuntimeLeafRecord>()
        const boundStatusWorktrees = new Set<string>()
        const rendererBindings =
          graph === rendererGraph
            ? new Map<string, string | null>()
            : this.captureRendererStatusBindings(
                rendererGraph,
                changedMobileWorktrees,
                boundStatusWorktrees
              )
        const graphSyncedAt = this.nextTitleObservationSequence()
        // Stamp this graph's surfaces; newer records survive until the next statement (pty-recorded-surface-topology.ts).
        // Exempt the one-shot headless placeholder: it names no renderer panes and cannot re-stamp later claims (#18191).
        if (windowId !== HEADLESS_RUNTIME_WINDOW_ID) {
          this.terminalIdentity.advanceGraphSequence()
        }

        // Preserve live CLI handles while reload briefly publishes leaves without PTYs.
        const preserveLivePtysDuringReload = this.graphStatus === 'reloading'
        const getIncomingPtyIds = windowGraphLeaves.createLazyIncomingPtyIds(lifecycleLeaves)
        const nextPtyIds = new Set<string>()
        let reusedOldLeafCount = 0
        let owns = this.captureMainOwnership()
        for (const leaf of lifecycleLeaves) {
          if (leaf.ptyId) {
            if (leaf.parked) {
              this.orchestrationMailboxPointerDelivery.markPtyColdParked(leaf.ptyId)
            } else {
              this.orchestrationMailboxPointerDelivery.clearPtyColdParked(leaf.ptyId)
            }
          }
          const leafKey = this.leafRecordReuse.keyOf(leaf, this.getLeafKey)
          const existing = this.leaves.get(leafKey)
          const unchangedUnbound =
            graph !== rendererGraph && this.leafRecordReuse.isUnchangedUnbound(existing, leaf)
          // Why: status rows are keyed by UUID leaf ids; older or mirrored leaves can't carry one.
          if (
            graph === rendererGraph &&
            isTerminalLeafId(leaf.leafId) &&
            (changedMobileWorktrees.has(leaf.worktreeId) || existing?.ptyId !== leaf.ptyId)
          ) {
            rendererBindings.set(makePaneKey(leaf.tabId, leaf.leafId), leaf.ptyId)
            boundStatusWorktrees.add(leaf.worktreeId)
          }
          const { ptyId, ptyGeneration } = unchangedUnbound
            ? { ptyId: null, ptyGeneration: existing!.ptyGeneration }
            : windowGraphLeaves.resolveIncomingLeafPty(
                leaf,
                existing,
                preserveLivePtysDuringReload,
                (id) => this.isLeafRemountingLivePty(id, getIncomingPtyIds())
              )
          const existingPty = ptyId ? this.ptysById.get(ptyId) : undefined
          // Retained history stays addressable; whether the terminal runs is graphLeafConnected's call.
          const connected = unchangedUnbound
            ? false
            : this.graphLeafConnected(ptyId, leaf.worktreeId, owns(leaf.worktreeId))
          const writable = this.graphStatus === 'ready' && connected
          const nextLeaf = this.leafRecordReuse.record(leafKey, {
            leaf,
            existing,
            existingPty,
            ptyId,
            ptyGeneration,
            connected,
            writable,
            graphSyncedAt
          })
          if (existing !== undefined && !nextLeaves.has(leafKey)) {
            reusedOldLeafCount += 1
          }
          nextLeaves.set(leafKey, nextLeaf)
          if (nextLeaf.ptyId) {
            nextPtyIds.add(nextLeaf.ptyId)
            if (leaf.ptyId === null) {
              this.provisionalRetainedLeafKeys.add(leafKey)
            }
          }

          // Main-owned pane presence does not prove its terminal is connected.
          if (leaf.ptyId && connected && !owns(leaf.worktreeId)) {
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
            owns = this.captureMainOwnership() // The record can move its workspace's partition.
          }

          if (
            existing &&
            (existing.ptyId !== ptyId || existing.ptyGeneration !== ptyGeneration) &&
            !this.sleptLeafHandles.retain(nextLeaf, existing.ptyId, ptyId, ptyGeneration)
          ) {
            this.terminalHandleRetirement.retireLeaf(leafKey)
          }
        }
        if (reusedOldLeafCount < this.leaves.size) {
          recordLayoutFallback('window_graph.stale_leaves_full_scan')
          windowGraphLeaves.reconcileStaleWindowGraphLeaves({
            previousLeaves: this.leaves,
            nextLeaves,
            nextPtyIds,
            preserveLivePtysDuringReload,
            markPtyColdParked: (ptyId) =>
              this.orchestrationMailboxPointerDelivery.markPtyColdParked(ptyId),
            getIncarnationHandle: (ptyId) => this.handleByPtyIncarnation.get(ptyId),
            getPtyIncarnationId: (ptyId) => this.ptysById.get(ptyId)?.incarnationId,
            getHandleByPtyId: (ptyId) => this.handleByPtyId.get(ptyId),
            getHandleByLeafKey: (leafKey) => this.handleByLeafKey.get(leafKey),
            onProcesslessLeafDropped: this.leafRecordReuse.noteProcesslessChange,
            unbindLeaf: (leafKey) => this.terminalIdentity.unbindLeaf(leafKey),
            carrySleptLeafHandle: (leafKey, leaves) => this.sleptLeafHandles.carry(leafKey, leaves),
            onReloadPreservedLeaf: (leafKey) => this.provisionalRetainedLeafKeys.add(leafKey),
            invalidateLeafHandle: (leafKey) => this.terminalHandleRetirement.retireLeaf(leafKey)
          })
        }
        keepDetachedPreAllocatedLeaves(
          this.detachedPreAllocatedLeaves,
          { leaves: nextLeaves, ptyIds: nextPtyIds },
          (ptyId) => this.handleByPtyId.has(ptyId),
          (leaf) => this.getLeafKey(leaf.tabId, leaf.leafId)
        )
        this.terminalIdentity.replaceLeaves(
          nextLeaves,
          this.leafRecordReuse.takeProcesslessChanges()
        )
        const leavesChanged = this.leaves !== previousLeaves
        this.leafRecordReuse.settle(nextLeaves, this.leaves)
        if (leavesChanged) {
          this.rebuildLeafPtyIndex()
        }
        this.followExportedPaneKeys()
        this.terminalHandles.reconcileIncarnations()
        // Graph-only changes affect mobile handles/titles/liveness too; fan out the union on the same 50ms trailing edge, reading latest state at emission.
        if (this.tabs !== previousTabs || leavesChanged) {
          windowGraphLeaves.bumpGraphOnlyMobileChangedWorktrees(
            visibleGraphChangedWorktrees(previousTabs, previousLeaves, this.tabs, this.leaves),
            changedMobileWorktrees,
            this.mobileSessionTabsByWorktree,
            (worktreeId, stored) => this.bumpMobileSessionSnapshotVersion(worktreeId, stored)
          )
        }
        this.finishInstalledWindowGraph({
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
          invalidateOrchestrationReply:
            !graphWasReady ||
            (leavesChanged && haveOrchestrationRelevantLeavesChanged(previousLeaves, this.leaves))
        })
        if (
          graphDelta !== null &&
          windowId !== HEADLESS_RUNTIME_WINDOW_ID &&
          this.graphStatus === 'ready' &&
          this.detachedPreAllocatedLeaves.size === 0 &&
          lifecycleLeaves.length === graph.leaves.length &&
          nextLeaves.size === lifecycleLeaves.length
        ) {
          this.lastInstalledGraphToken = graphDelta.toToken
          this.lastInstalledGraphStructureVersion = this.terminalIdentity.graphStructureVersion
        } else {
          this.lastInstalledGraphToken = null
        }
      }
    } finally {
      this.leafRecordReuse.takeProcesslessChanges()
      this.leafRecordReuse.clearPending()
      this.activeScopedTitleAuthority = previousActiveScoped
    }
    // Main reinstalling its own panes under the same publisher does not supersede that publisher's graph.
    return this.buildWindowGraphSyncReply({
      windowId,
      graph,
      options,
      mobileSessionResyncWorktrees
    })
  }
}
