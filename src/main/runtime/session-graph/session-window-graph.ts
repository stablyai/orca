import { OrcaRuntimeWithSleptLeafHandles } from './slept-leaf-handles'
import type {
  RuntimeRendererSyncWindowGraph,
  RuntimeSyncWindowGraph,
  RuntimeSyncWindowGraphResult
} from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { assertUniqueRuntimeGraphTabIds } from './runtime-graph-tab-ids'
import { isTerminalLeafId, makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeLeafRecord } from '../terminal/records/runtime-terminal-state-records'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import { startedMainTerminalSurfaces } from '../terminal/surface/main-terminal-surfaces'
import { keepDetachedPreAllocatedLeaves } from './detached-pre-allocated-leaves'
import { LeafRecordReuse } from './unchanged-leaf-record'
import { assertBrowserPageInventoryFrames } from '../session-tabs/inventory/mobile-session-inventory-base'
import { haveOrchestrationRelevantLeavesChanged } from './sync-leaf-record'
import * as windowGraphLeaves from './window-graph-stale-leaves'

type Graph = RuntimeSyncWindowGraph

export abstract class OrcaRuntimeWithSyncWindowGraph extends OrcaRuntimeWithSleptLeafHandles {
  /** Layout-owner builds: main's panes in place of the window's (session-tabs-inventory.ts). */
  protected abstract withMainSurfaces(windowId: number, graph: Graph): Graph
  declare protected terminalGroupGridSizes?: RuntimeSyncWindowGraph['terminalGroupGridSizes']
  declare protected singleGroupWorkspaceGridSize?: RuntimeSyncWindowGraph['singleGroupWorkspaceGridSize']
  private windowGraphs = 0
  private readonly leafRecordReuse = new LeafRecordReuse()

  /** A serve or orcad host: no owner window here ever answers a card. */
  servesWithoutWindow = (): boolean => this.servesHeadlessGraph

  /** No window attached; main stands in for one (serve, orcad, or a main-owned layout between windows). */
  hasHeadlessAuthority(): boolean {
    return this.authoritativeWindowId === HEADLESS_RUNTIME_WINDOW_ID
  }

  shouldRelayTerminalBrowserOpens(): boolean {
    return this.hasHeadlessAuthority()
  }

  async syncWindowGraph(
    windowId: number,
    graph: RuntimeSyncWindowGraph | RuntimeRendererSyncWindowGraph,
    options?: { includeAgentSenders?: boolean }
  ): Promise<RuntimeSyncWindowGraphResult> {
    return this.installWindowGraph(windowId, graph, options)()
  }

  /** Installs the graph; the returned reply reads state as of the call. Main's own republish
   *  answers no one, so it never builds one. */
  protected installWindowGraph(
    windowId: number,
    graph: RuntimeSyncWindowGraph | RuntimeRendererSyncWindowGraph,
    options?: { includeAgentSenders?: boolean; republishedByMain?: boolean }
  ): () => RuntimeSyncWindowGraphResult | Promise<RuntimeSyncWindowGraphResult> {
    // Reject duplicate bare tab ids before mutating authority/state or indexes could route PTYs to the wrong worktree.
    assertUniqueRuntimeGraphTabIds(graph.tabs)
    assertBrowserPageInventoryFrames(graph.mobileSessionTabs)
    const rendererGeneration = this.admitWindowPublisher(windowId, graph)
    const scopedTitleAuthority = this.beginScopedSessionTitleAuthority(windowId, rendererGeneration)
    const previousTitleAuthority = scopedTitleAuthority ? null : this.captureSessionTitleAuthority()
    const rendererGraph = graph
    if (windowId === HEADLESS_RUNTIME_WINDOW_ID) {
      this.headlessGraphFallbackAvailable = true
      this.servesHeadlessGraph = true
      this.rendererGeneration = null
    }
    const previousActiveScoped = this.activeScopedTitleAuthority
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      this.activeScopedTitleAuthority = scopedTitleAuthority
    }
    let mobileSessionResyncWorktrees: Set<string>
    try {
      graph = ORCA_LAYOUT_OWNER_IS_MAIN ? this.withMainSurfaces(windowId, graph) : graph
      let trackedMainOwned = ORCA_LAYOUT_OWNER_IS_MAIN
        ? (startedMainTerminalSurfaces(this)?.ownedWorkspaces() ?? null)
        : null

      if (graph.terminalGroupGridSizes) {
        // Merged, not replaced: a group in a worktree the window is not showing keeps its last size.
        this.terminalGroupGridSizes = {
          ...this.terminalGroupGridSizes,
          ...graph.terminalGroupGridSizes
        }
      }
      if (graph.singleGroupWorkspaceGridSize) {
        this.singleGroupWorkspaceGridSize = graph.singleGroupWorkspaceGridSize
      }
      const graphWasReady = this.graphStatus === 'ready'
      const previousTabs = this.tabs
      const previousLeaves = this.leaves
      this.terminalIdentity.replaceTabs(graph.tabs)
      const lifecycleLeaves = this.reconcileMobileSessionRetirementFences(graph.leaves)
      mobileSessionResyncWorktrees = new Set<string>()
      const absorbedMobileAliases = new Map<string, string[]>()
      const changedMobileWorktrees = this.syncMobileSessionTabs(
        graph.mobileSessionTabs,
        graph.unchangedMobileSessionWorktrees,
        mobileSessionResyncWorktrees,
        rendererGeneration,
        rendererGraph.mobileSessionTabs,
        scopedTitleAuthority?.record,
        absorbedMobileAliases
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
        // Why: status rows are keyed by UUID leaf ids; older or mirrored leaves can't carry one.
        if (
          graph === rendererGraph &&
          isTerminalLeafId(leaf.leafId) &&
          (changedMobileWorktrees.has(leaf.worktreeId) || existing?.ptyId !== leaf.ptyId)
        ) {
          rendererBindings.set(makePaneKey(leaf.tabId, leaf.leafId), leaf.ptyId)
          boundStatusWorktrees.add(leaf.worktreeId)
        }
        const ptyId =
          leaf.ptyId === null &&
          existing?.ptyId &&
          (preserveLivePtysDuringReload ||
            this.isLeafRemountingLivePty(existing.ptyId, getIncomingPtyIds()))
            ? existing.ptyId
            : leaf.ptyId
        const ptyGeneration =
          existing && existing.ptyId !== ptyId
            ? existing.ptyGeneration + 1
            : (existing?.ptyGeneration ?? 0)
        const existingPty = ptyId ? this.ptysById.get(ptyId) : undefined
        // Retained history stays addressable; whether the terminal runs is graphLeafConnected's call.
        const connected = this.graphLeafConnected(ptyId, leaf.worktreeId, owns(leaf.worktreeId))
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
            ORCA_LAYOUT_OWNER_IS_MAIN
              ? (startedMainTerminalSurfaces(this)?.ownedWorkspaces() ?? null)
              : null
          )
          owns = this.captureMainOwnership() // The record can move its workspace's partition.
        }

        if (existing && (existing.ptyId !== ptyId || existing.ptyGeneration !== ptyGeneration)) {
          if (!this.retainLeafHandle(nextLeaf, existing.ptyId, ptyId, ptyGeneration)) {
            this.invalidateLeafHandle(leafKey)
          }
        }
      }
      if (reusedOldLeafCount < this.leaves.size) {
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
          unbindLeaf: (leafKey) => this.terminalIdentity.unbindLeaf(leafKey),
          carrySleptLeafHandle: (leafKey, leaves) => this.carrySleptLeafHandle(leafKey, leaves),
          invalidateLeafHandle: (leafKey) => this.invalidateLeafHandle(leafKey)
        })
      }

      keepDetachedPreAllocatedLeaves(
        this.detachedPreAllocatedLeaves,
        { leaves: nextLeaves, ptyIds: nextPtyIds },
        (ptyId) => this.handleByPtyId.has(ptyId),
        (leaf) => this.getLeafKey(leaf.tabId, leaf.leafId)
      )

      this.terminalIdentity.replaceLeaves(nextLeaves)
      const leavesChanged = this.leaves !== previousLeaves
      this.leafRecordReuse.settle(nextLeaves, this.leaves)
      this.pruneSleptLeafHandles()
      if (leavesChanged) {
        this.rebuildLeafPtyIndex()
      }
      this.followExportedPaneKeys()
      this.reconcilePtyIncarnationHandles()
      // Graph-only changes affect mobile handles/titles/liveness too; fan out the union on the same 50ms trailing edge, reading latest state at emission.
      if (this.tabs !== previousTabs || leavesChanged) {
        windowGraphLeaves.bumpGraphOnlyMobileChangedWorktrees(
          this.collectMobileVisibleGraphChangedWorktrees(previousTabs, previousLeaves),
          changedMobileWorktrees,
          this.mobileSessionTabsByWorktree,
          (worktreeId, stored) => this.bumpMobileSessionSnapshotVersion(worktreeId, stored)
        )
      }
      const isAuthoritativeGraphPublisher = windowId === this.authoritativeWindowId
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
      if (rendererGeneration !== undefined) {
        this.rendererGeneration = rendererGeneration
      }
      if (typeof rendererGeneration === 'string') {
        this.reconcileRendererStatusMembership(
          rendererGeneration,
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
        leaves: this.leaves,
        previousLeaves,
        graphWasReady,
        hasOrchestrationDb: Boolean(this._orchestrationDb),
        hasDispatchContexts: Boolean(this._orchestrationDb?.hasAnyDispatchContexts()),
        adoptPreAllocatedHandle: (leaf) => this.adoptPreAllocatedHandle(leaf),
        issueHandle: (leaf) => this.issueHandle(leaf),
        deliverPendingMessagesForPty: (ptyId) => this.deliverPendingMessagesForPty(ptyId)
      })

      // createTerminal waits for graph sync; drain callbacks only after updating leaves.
      for (const cb of Array.from(this.graphSyncCallbacks)) {
        cb()
      }

      if (
        !graphWasReady ||
        (leavesChanged && haveOrchestrationRelevantLeavesChanged(previousLeaves, this.leaves))
      ) {
        this.agentProjections.orchestrationReply.invalidate()
      }
    } finally {
      this.activeScopedTitleAuthority = previousActiveScoped
    }

    // Main reinstalling its own panes under the same publisher does not supersede that publisher's graph.
    const windowGraph = options?.republishedByMain ? this.windowGraphs : ++this.windowGraphs
    return windowGraphLeaves.createWindowGraphSyncReplyReader({
      windowId,
      windowGraph,
      includeAgentSenders: options?.includeAgentSenders,
      graph,
      mobileSessionResyncWorktrees,
      isCurrent: () =>
        this.windowGraphs === windowGraph &&
        this.authoritativeWindowId === windowId &&
        this.graphStatus === 'ready',
      getNativeChatLaunchDraftResolutions: () =>
        this.getNativeChatLaunchDraftResolutionClientEventSnapshot(),
      getStatus: () => this.getStatus(),
      agentSenderGraphReply: (base) => this.agentSenderGraphReply(base),
      orchestrationReplySince: (base) => this.agentProjections.orchestrationReply.since(base),
      withPreparedSenders: (fn) => this.agentProjections.senders.withPreparedPublication(fn)
    })
  }
}
