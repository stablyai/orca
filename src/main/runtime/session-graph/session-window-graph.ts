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
import { keepDetachedPreAllocatedLeaves } from './detached-pre-allocated-leaves'
import { LeafRecordReuse } from './unchanged-leaf-record'
import { assertBrowserPageInventoryFrames } from '../session-tabs/inventory/mobile-session-inventory-base'
import { readTerminalTailPreview } from '../terminal/output/tail/terminal-tail-state'
import { haveOrchestrationRelevantLeavesChanged } from './sync-leaf-record'

type Graph = RuntimeSyncWindowGraph

export abstract class OrcaRuntimeWithSyncWindowGraph extends OrcaRuntimeWithSleptLeafHandles {
  /** Layout-owner builds: main's panes in place of the window's (session-tabs-inventory.ts). */
  protected abstract withMainSurfaces(
    windowId: number,
    graph: Graph,
    republishedByMain?: boolean
  ): Graph
  declare protected terminalGroupGridSizes?: RuntimeSyncWindowGraph['terminalGroupGridSizes']
  declare protected singleGroupWorkspaceGridSize?: RuntimeSyncWindowGraph['singleGroupWorkspaceGridSize']
  private readonly headlessGraphSeq = { value: 0 }
  private readonly leafRecordReuse = new LeafRecordReuse()

  /** A serve or orcad host: no owner window here ever answers a card. */
  servesWithoutWindow = (): boolean => this.servesHeadlessGraph

  shouldRelayTerminalBrowserOpens(): boolean {
    return this.authoritativeWindowId === HEADLESS_RUNTIME_WINDOW_ID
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
    // Switch point: main's own rows change outside this sync, so only a window-owned build scopes the title check.
    const scopedTitleAuthority = ORCA_LAYOUT_OWNER_IS_MAIN
      ? null
      : this.beginScopedSessionTitleAuthority(windowId, rendererGeneration)
    const previousTitleAuthority = scopedTitleAuthority ? null : this.captureSessionTitleAuthority()
    const rendererGraph = graph
    if (windowId === HEADLESS_RUNTIME_WINDOW_ID) {
      this.headlessGraphFallbackAvailable = true
      this.servesHeadlessGraph = true
      this.rendererGeneration = null
    }
    graph = ORCA_LAYOUT_OWNER_IS_MAIN
      ? this.withMainSurfaces(windowId, graph, options?.republishedByMain)
      : graph

    if (!options?.republishedByMain && this.windowPublishers.recordGrids(windowId, graph)) {
      this.terminalGroupGridSizes = this.windowPublishers.grids.byGroupId
      this.singleGroupWorkspaceGridSize = this.windowPublishers.grids.singleGroupFor(
        this.authoritativeWindowId,
        this.authoritativeWindowId
      )
    }
    const graphWasReady = this.graphStatus === 'ready'
    const previousTabs = this.tabs
    const previousLeaves = this.leaves
    this.terminalIdentity.replaceTabs(graph.tabs)
    const lifecycleLeaves = this.reconcileMobileSessionRetirementFences(graph.leaves)
    const isAuthoritativeGraphPublisher = windowId === this.authoritativeWindowId
    const mobileSessionResyncWorktrees = new Set<string>()
    const changedMobileWorktrees = this.syncMobileSessionTabs(
      graph.mobileSessionTabs,
      graph.unchangedMobileSessionWorktrees,
      mobileSessionResyncWorktrees,
      rendererGeneration,
      rendererGraph.mobileSessionTabs,
      scopedTitleAuthority?.record,
      windowId
    )
    if (windowId !== HEADLESS_RUNTIME_WINDOW_ID) {
      const incomingMobileWorktrees =
        graph.mobileSessionTabs !== undefined
          ? new Set(graph.mobileSessionTabs.map((snapshot) => snapshot.worktree))
          : null
      this.windowPublishers.consumePendingMobileResync(
        windowId,
        incomingMobileWorktrees,
        (worktreeId) => this.mobileSessionTabsByWorktree.has(worktreeId),
        mobileSessionResyncWorktrees
      )
    }
    const nextLeaves = new Map<string, RuntimeLeafRecord>()
    const rendererBindings =
      graph === rendererGraph
        ? new Map<string, string | null>()
        : this.captureRendererStatusBindings(rendererGraph, changedMobileWorktrees)
    const graphSyncedAt = this.nextTitleObservationSequence()
    // Stamp this graph's surfaces; newer records survive until the next statement (pty-recorded-surface-topology.ts).
    // Exempt the one-shot headless placeholder: it names no renderer panes and cannot re-stamp later claims (#18191).
    if (windowId !== HEADLESS_RUNTIME_WINDOW_ID) {
      this.terminalIdentity.advanceGraphSequence()
    }

    // Preserve live CLI handles while reload briefly publishes leaves without PTYs.
    const preserveLivePtysDuringReload = this.graphStatus === 'reloading'
    const incomingPtyIds = new Set(lifecycleLeaves.map((leaf) => leaf.ptyId).filter(Boolean))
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
      }
      const ptyId =
        leaf.ptyId === null &&
        existing?.ptyId &&
        (preserveLivePtysDuringReload ||
          this.isLeafRemountingLivePty(existing.ptyId, incomingPtyIds))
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
      const input = { leaf, existing, existingPty, ptyId, ptyGeneration, connected, writable }
      const nextLeaf = this.leafRecordReuse.record(leafKey, { ...input, graphSyncedAt })
      nextLeaves.set(leafKey, nextLeaf)

      // Main-owned pane presence does not prove its terminal is connected.
      if (leaf.ptyId && connected && !owns(leaf.worktreeId)) {
        this.recordPtyWorktree(leaf.ptyId, leaf.worktreeId, {
          connected: true,
          lastOutputAt: existing?.ptyId === leaf.ptyId ? existing.lastOutputAt : null,
          preview:
            existing?.ptyId === leaf.ptyId
              ? existingPty
                ? (existing.tailPreview ?? '')
                : readTerminalTailPreview(existing)
              : '',
          tabId: leaf.tabId,
          paneKey: this.makeRuntimePaneKey(leaf),
          surfaceRecordedAtGraphSequence: this.graphSequence
        })
        owns = this.captureMainOwnership() // The record can move its workspace's partition.
      }

      if (existing && (existing.ptyId !== ptyId || existing.ptyGeneration !== ptyGeneration)) {
        if (!this.retainLeafHandle(nextLeaf, existing.ptyId, ptyId, ptyGeneration)) {
          this.invalidateLeafHandle(leafKey)
        }
      }
    }
    // Compute before stale-leaf preservation so a rebound PTY cannot acquire duplicate handles/React keys.
    const nextPtyIds = new Set(
      [...nextLeaves.values()].map((leaf) => leaf.ptyId).filter((ptyId): ptyId is string => !!ptyId)
    )
    for (const oldLeafKey of this.leaves.keys()) {
      if (!nextLeaves.has(oldLeafKey)) {
        const oldLeaf = this.leaves.get(oldLeafKey)
        if (oldLeaf?.ptyId && !nextPtyIds.has(oldLeaf.ptyId)) {
          // A cold-parked PTY remains alive without a graph leaf; hold its
          // staged Enter until a live idle frame authorizes submission.
          this.orchestrationMailboxPointerDelivery.markPtyColdParked(oldLeaf.ptyId)
        }
        const retainedIncarnation = oldLeaf?.ptyId
          ? this.handleByPtyIncarnation.get(oldLeaf.ptyId)
          : undefined
        if (
          preserveLivePtysDuringReload &&
          oldLeaf?.ptyId &&
          (this.handleByPtyId.has(oldLeaf.ptyId) ||
            (retainedIncarnation &&
              retainedIncarnation.incarnationId ===
                this.ptysById.get(oldLeaf.ptyId)?.incarnationId)) &&
          !nextPtyIds.has(oldLeaf.ptyId)
        ) {
          // CLI agents retain their exported handles while the reloaded renderer rebinds panes.
          nextLeaves.set(oldLeafKey, oldLeaf)
          nextPtyIds.add(oldLeaf.ptyId)
        } else if (oldLeaf?.ptyId && nextPtyIds.has(oldLeaf.ptyId)) {
          // The new live leaf owns this PTY; drop the stale alias to avoid duplicate handles/React keys.
          // Preserve any shared PTY handle; invalidate leaf-unique handles so old waiters fail instead of hanging.
          const oldHandle = this.handleByLeafKey.get(oldLeafKey)
          const incarnationHandle = retainedIncarnation?.handle
          if (
            oldHandle !== undefined &&
            (oldHandle === this.handleByPtyId.get(oldLeaf.ptyId) || oldHandle === incarnationHandle)
          ) {
            this.terminalIdentity.unbindLeaf(oldLeafKey)
          } else {
            this.invalidateLeafHandle(oldLeafKey)
          }
        } else if (!this.carrySleptLeafHandle(oldLeafKey, nextLeaves)) {
          this.invalidateLeafHandle(oldLeafKey)
        }
      }
    }

    keepDetachedPreAllocatedLeaves(
      this.detachedPreAllocatedLeaves,
      { leaves: nextLeaves, ptyIds: nextPtyIds },
      (ptyId) => this.handleByPtyId.has(ptyId),
      (leaf) => this.getLeafKey(leaf.tabId, leaf.leafId)
    )

    this.terminalIdentity.replaceLeaves(nextLeaves)
    this.leafRecordReuse.settle(nextLeaves, this.leaves)
    this.pruneSleptLeafHandles()
    this.rebuildLeafPtyIndex()
    this.followExportedPaneKeys()
    this.reconcilePtyIncarnationHandles()
    // Graph-only changes affect mobile handles/titles/liveness too; fan out the union on the same 50ms trailing edge, reading latest state at emission.
    for (const worktreeId of this.collectMobileVisibleGraphChangedWorktrees(
      previousTabs,
      previousLeaves
    )) {
      if (changedMobileWorktrees.has(worktreeId)) {
        continue
      }
      const stored = this.mobileSessionTabsByWorktree.get(worktreeId)
      if (!stored) {
        continue
      }
      // Clients discard same-epoch non-increasing versions; bump graph-only changes locally without changing accepted-renderer tracking.
      this.storeMobileSessionSnapshot(worktreeId, {
        ...stored,
        snapshotVersion: stored.snapshotVersion + 1
      })
      changedMobileWorktrees.add(worktreeId)
    }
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
    this.windowPublishers.recordGeneration(this.windowPublishers.get(windowId), rendererGeneration)
    if (isAuthoritativeGraphPublisher && rendererGeneration !== undefined) {
      this.rendererGeneration = rendererGeneration
    }
    const statusEpoch =
      rendererGeneration ??
      (isAuthoritativeGraphPublisher
        ? this.rendererGeneration
        : (this.windowPublishers.get(windowId)?.rendererGeneration ?? null))
    if (typeof statusEpoch === 'string') {
      this.reconcileRendererStatusMembership(
        windowId,
        statusEpoch,
        isAuthoritativeGraphPublisher,
        rendererGraph,
        rendererBindings,
        changedMobileWorktrees
      )
    }
    if (scopedTitleAuthority) {
      scopedTitleAuthority.republish(changedMobileWorktrees)
    } else if (previousTitleAuthority) {
      this.republishSessionTitleAuthorityChanges(previousTitleAuthority, changedMobileWorktrees)
    }
    for (const worktreeId of changedMobileWorktrees) {
      if (this.mobileSessionTabsByWorktree.has(worktreeId)) {
        this.scheduleMobileSessionTabsChanged(worktreeId)
      }
    }
    for (const [leafKey, leaf] of this.leaves) {
      this.adoptPreAllocatedHandle(leaf)
      if (leaf.ptyId && this._orchestrationDb?.hasAnyDispatchContexts()) {
        this.issueHandle(leaf)
      }
      const previousLeaf = previousLeaves.get(leafKey)
      // A pane newly showing a terminal can bind it to the pane's Run or Dispatch mailbox.
      if (
        this._orchestrationDb &&
        leaf.ptyId &&
        leaf.writable &&
        (!graphWasReady || previousLeaf?.ptyId !== leaf.ptyId || !previousLeaf.writable)
      ) {
        this.deliverPendingMessagesForPty(leaf.ptyId)
      }
    }

    // createTerminal waits for graph sync; drain callbacks only after updating leaves.
    for (const cb of Array.from(this.graphSyncCallbacks)) {
      cb()
    }

    if (!graphWasReady || haveOrchestrationRelevantLeavesChanged(previousLeaves, this.leaves)) {
      this.agentProjections.orchestrationReply.invalidate()
    }

    // Main reinstalling its own panes under the same publisher does not supersede that publisher's graph.
    return this.buildWindowGraphSyncReply({
      windowId,
      graph,
      options,
      headlessSeq: this.headlessGraphSeq,
      mobileSessionResyncWorktrees
    })
  }
}
