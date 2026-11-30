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
import { AgentOrchestrationGraphRevision } from '../orchestration/crew/agent-orchestration-graph-revision'
import { keepDetachedPreAllocatedLeaves } from './detached-pre-allocated-leaves'
import { buildLeafRecord, LeafRecordReuse } from './unchanged-leaf-record'
import { assertBrowserPageInventoryFrames } from '../session-tabs/inventory/mobile-session-inventory-base'

type Graph = RuntimeSyncWindowGraph

export abstract class OrcaRuntimeWithSyncWindowGraph extends OrcaRuntimeWithSleptLeafHandles {
  /** Layout-owner builds: main's panes in place of the window's (session-tabs-inventory.ts). */
  protected abstract withMainSurfaces(windowId: number, graph: Graph): Graph
  declare protected terminalGroupGridSizes?: RuntimeSyncWindowGraph['terminalGroupGridSizes']
  declare protected singleGroupWorkspaceGridSize?: RuntimeSyncWindowGraph['singleGroupWorkspaceGridSize']
  private readonly orchestrationReply = new AgentOrchestrationGraphRevision(
    this.agentOrchestrationProjection
  )
  private windowGraphs = 0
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
    const previousTitleAuthority = this.captureSessionTitleAuthority()
    const rendererGraph = graph
    if (windowId === HEADLESS_RUNTIME_WINDOW_ID) {
      this.headlessGraphFallbackAvailable = true
      this.servesHeadlessGraph = true
      this.rendererGeneration = null
    }
    graph = ORCA_LAYOUT_OWNER_IS_MAIN ? this.withMainSurfaces(windowId, graph) : graph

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
    const mobileSessionResyncWorktrees = new Set<string>()
    const changedMobileWorktrees = this.syncMobileSessionTabs(
      graph.mobileSessionTabs,
      graph.unchangedMobileSessionWorktrees,
      mobileSessionResyncWorktrees,
      rendererGeneration,
      rendererGraph.mobileSessionTabs
    )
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
    // Records to tie to the leaf they were built or kept from, once the sync's map is final.
    const tied: [string, RuntimeLeafRecord, RuntimeSyncWindowGraph['leaves'][number]][] = []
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
      const tailSource = existing?.ptyId === ptyId ? existing : existingPty
      const derived = { ptyId, ptyGeneration, connected, writable }
      const kept = ORCA_LAYOUT_OWNER_IS_MAIN
        ? this.leafRecordReuse.reusable(existing, leaf, derived, tailSource, graphSyncedAt)
        : null
      const nextLeaf = kept ?? buildLeafRecord(leaf, derived, existing, tailSource, graphSyncedAt)
      if (ORCA_LAYOUT_OWNER_IS_MAIN && !(kept && this.leafRecordReuse.builtFromLeaf(kept, leaf))) {
        tied.push([leafKey, nextLeaf, leaf])
      }
      nextLeaves.set(leafKey, nextLeaf)

      // Main-owned pane presence does not prove its terminal is connected.
      if (leaf.ptyId && connected && !owns(leaf.worktreeId)) {
        this.recordPtyWorktree(leaf.ptyId, leaf.worktreeId, {
          connected: true,
          lastOutputAt: existing?.ptyId === leaf.ptyId ? existing.lastOutputAt : null,
          preview: existing?.ptyId === leaf.ptyId ? existing.preview : '',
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
    // A later entry under the same key (a duplicate leaf, or a kept detached one) replaced this one.
    for (const [leafKey, nextLeaf, leaf] of tied) {
      if (nextLeaves.get(leafKey) === nextLeaf) {
        this.leafRecordReuse.installed(this.leaves.get(leafKey), leaf)
      }
    }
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
        changedMobileWorktrees
      )
    }
    this.republishSessionTitleAuthorityChanges(previousTitleAuthority, changedMobileWorktrees)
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

    // Main reinstalling its own panes under the same publisher does not supersede that publisher's graph.
    const windowGraph = options?.republishedByMain ? this.windowGraphs : ++this.windowGraphs
    const consume = () => {
      if (
        this.windowGraphs !== windowGraph ||
        this.authoritativeWindowId !== windowId ||
        this.graphStatus !== 'ready'
      ) {
        throw new Error('Runtime graph publisher belongs to a superseded renderer generation')
      }
      const nativeChatLaunchDraftResolutions =
        this.getNativeChatLaunchDraftResolutionClientEventSnapshot().map(
          ({ tabId, text, createdAt }) => ({ tabId, text, createdAt })
        )
      return {
        ...this.getStatus(),
        ...(options?.includeAgentSenders === false || windowId === HEADLESS_RUNTIME_WINDOW_ID
          ? {}
          : this.agentSenderGraphReply(graph.agentSenderBase)),
        ...this.orchestrationReply.since(graph.agentOrchestrationBase),
        ...(nativeChatLaunchDraftResolutions.length > 0
          ? { nativeChatLaunchDraftResolutions }
          : {}),
        ...(mobileSessionResyncWorktrees.size > 0
          ? { mobileSessionResyncWorktrees: [...mobileSessionResyncWorktrees] }
          : {})
      }
    }
    return () =>
      options?.includeAgentSenders === false || windowId === HEADLESS_RUNTIME_WINDOW_ID
        ? consume()
        : this.agentProjections.senders.withPreparedPublication(consume)
  }
}
