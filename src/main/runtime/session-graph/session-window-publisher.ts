import type { RendererStatusReplica } from './renderer-status-replica'
import { windowStatusReplicaPool } from './window-status-replica-pool'
import { collectWindowStatusMembers } from './window-status-membership'
import { isTerminalLeafId, makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import type {
  RendererStatusPublication,
  RendererStatusAck
} from '../../../shared/agent-status/renderer-status-publication'
import { OrcaRuntimeWithAttachWindow } from './session-graph-promotion'
import type {
  RuntimeMobileSessionTabsSnapshot,
  RuntimeRendererSyncWindowGraph,
  RuntimeSyncWindowGraph,
  RuntimeSyncWindowGraphResult
} from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { startedMainTerminalSurfaces } from '../terminal/surface/main-terminal-surfaces'
import { MainRowStatusMembersCollector } from './main-row-status-members'
import { warmBundledMobileWebBundle } from '../rpc/methods/mobile-delivery/bundled-mobile-web-bundle'

export abstract class OrcaRuntimeWithAdmitWindowPublisher extends OrcaRuntimeWithAttachWindow {
  protected abstract hasTerminalStatusListeners(): boolean
  private readHasPairedRemoteClients: ((scope?: 'mobile') => boolean | Promise<boolean>) | null =
    null

  shouldRelayTerminalBrowserOpens(): boolean {
    return this.authoritativeWindowId === HEADLESS_RUNTIME_WINDOW_ID
  }

  /** Reports whether this host has any authenticated off-computer paired clients (#74772); 'mobile' asks for a paired phone. */
  setHasPairedRemoteClients(read: (scope?: 'mobile') => boolean | Promise<boolean>): void {
    this.readHasPairedRemoteClients = read
  }

  async hasPairedRemoteClients(scope?: 'mobile'): Promise<boolean> {
    return (await this.readHasPairedRemoteClients?.(scope)) === true
  }

  syncRendererAgentStatus(windowId: number, batch: RendererStatusPublication): RendererStatusAck {
    if (windowId !== this.authoritativeWindowId) {
      const publisher = this.windowPublishers.get(windowId)
      if (!publisher || publisher.rendererGeneration !== batch.epoch) {
        return { accepted: false, reason: 'superseded' }
      }
      if (publisher.status !== 'ready' || this.graphStatus !== 'ready') {
        return { accepted: false, reason: 'not-ready' }
      }
    } else if (this.rendererGeneration !== batch.epoch) {
      return { accepted: false, reason: 'superseded' }
    } else if (this.graphStatus !== 'ready') {
      return { accepted: false, reason: 'not-ready' }
    }
    const { worktrees, ...ack } = windowStatusReplicaPool(this).apply(windowId, batch)
    // Terminal status: with only chat-scoped listeners, owe the bump and build no frame.
    const listened = this.hasTerminalStatusListeners()
    for (const worktreeId of worktrees) {
      const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
      if (!snapshot) {
        continue
      }
      if (!listened) {
        this.mobileSessionTabsByWorktree.oweUnpublishedVersion(worktreeId)
        continue
      }
      // Status changes invalidate only this phone frame; graph hydration and activity stay idle.
      this.mobileSessionTabsByWorktree.set(worktreeId, {
        ...snapshot,
        snapshotVersion: snapshot.snapshotVersion + 1
      })
      this.scheduleMobileSessionTabsChanged(worktreeId)
    }
    return ack
  }

  /** Per-window held rows each main-written workspace's replica members were last taken from. */
  private readonly statusMembersFrom = new WeakMap<
    RendererStatusReplica,
    Map<string, RuntimeMobileSessionTabsSnapshot>
  >()
  private readonly mainRowCollectors = new WeakMap<
    RendererStatusReplica,
    MainRowStatusMembersCollector
  >()

  protected captureRendererStatusBindings(
    graph: RuntimeSyncWindowGraph,
    worktrees: ReadonlySet<string>,
    boundWorktrees?: Set<string>
  ): Map<string, string | null> {
    const bindings = new Map<string, string | null>()
    for (const leaf of graph.leaves) {
      if (
        isTerminalLeafId(leaf.leafId) &&
        (worktrees.has(leaf.worktreeId) ||
          this.leaves.get(this.getLeafKey(leaf.tabId, leaf.leafId))?.ptyId !== leaf.ptyId)
      ) {
        bindings.set(makePaneKey(leaf.tabId, leaf.leafId), leaf.ptyId)
        boundWorktrees?.add(leaf.worktreeId)
      }
    }
    return bindings
  }

  protected reconcileRendererStatusMembership(
    windowId: number,
    rendererGeneration: string,
    isAuthoritative: boolean,
    graph: RuntimeSyncWindowGraph,
    rawBindings: ReadonlyMap<string, string | null>,
    changedMobileWorktrees: Set<string>,
    boundWorktrees?: ReadonlySet<string>
  ): void {
    const pool = windowStatusReplicaPool(this)
    const replica = pool.ensureReplica(windowId)
    let fromMap = this.statusMembersFrom.get(replica)
    if (!fromMap) {
      fromMap = new Map()
      this.statusMembersFrom.set(replica, fromMap)
    }
    let mainRowCollector = this.mainRowCollectors.get(replica)
    if (!mainRowCollector) {
      mainRowCollector = new MainRowStatusMembersCollector()
      this.mainRowCollectors.set(replica, mainRowCollector)
    }
    const { members, reconciled } = collectWindowStatusMembers({
      pool,
      windowId,
      isAuthoritative,
      graph,
      rawBindings,
      changedMobileWorktrees,
      fromMap,
      mainWrites: this.captureMainOwnership(),
      getLeafWorktreeId: (tabId, leafId) =>
        this.leaves.get(this.getLeafKey(tabId, leafId))?.worktreeId,
      getLeafPaneTitle: (tabId, leafId) =>
        this.leaves.get(this.getLeafKey(tabId, leafId))?.paneTitle ?? undefined,
      getStoredSnapshot: (worktreeId) => this.mobileSessionTabsByWorktree.get(worktreeId),
      getAcceptedStamp: (worktreeId) =>
        this.acceptedRendererMobileSnapshotByWorktree.get(worktreeId),
      allStoredWorktreeIds: () => this.mobileSessionTabsByWorktree.keys(),
      mainRowCollector,
      mainRowContext: {
        owned: startedMainTerminalSurfaces(this)?.ownedWorkspaces() ?? null,
        snapshots: this.mobileSessionTabsByWorktree,
        tabs: this.tabs,
        leaves: this.leaves,
        getLeafKey: (tabId, leafId) => this.getLeafKey(tabId, leafId)
      },
      boundWorktrees
    })
    for (const worktreeId of pool.reconcileGraph(
      windowId,
      rendererGeneration,
      members,
      reconciled
    )) {
      if (!changedMobileWorktrees.has(worktreeId)) {
        const stored = this.mobileSessionTabsByWorktree.get(worktreeId)
        if (stored) {
          this.mobileSessionTabsByWorktree.set(worktreeId, {
            ...stored,
            snapshotVersion: stored.snapshotVersion + 1
          })
        }
      }
      changedMobileWorktrees.add(worktreeId)
    }
  }

  protected admitWindowPublisher(
    windowId: number,
    graph: RuntimeSyncWindowGraph | RuntimeRendererSyncWindowGraph
  ): string | null | undefined {
    if (
      windowId !== HEADLESS_RUNTIME_WINDOW_ID &&
      this.authoritativeWindowId === HEADLESS_RUNTIME_WINDOW_ID &&
      this.headlessGraphFallbackAvailable
    ) {
      if (windowId !== this.pendingHeadlessPromotionWindowId) {
        throw new Error('Runtime graph publisher does not match the pending desktop promotion')
      }
      // Accept late healthy graphs after failed promotion restores headless authority.
      this.attachWindow(windowId)
    }
    if (this.authoritativeWindowId === null) {
      this.authoritativeWindowId = windowId
      if (windowId !== HEADLESS_RUNTIME_WINDOW_ID) {
        this.windowPublishers.ensure(windowId)
      }
    }
    const isAuthoritative = windowId === this.authoritativeWindowId
    let publisher = this.windowPublishers.get(windowId)
    if (!isAuthoritative && !publisher) {
      throw new Error('Runtime graph publisher does not match the authoritative window')
    }
    if (isAuthoritative && windowId !== HEADLESS_RUNTIME_WINDOW_ID && !publisher) {
      publisher = this.windowPublishers.ensure(windowId)
    }
    const rendererGeneration =
      windowId === HEADLESS_RUNTIME_WINDOW_ID
        ? null
        : 'rendererGeneration' in graph && typeof graph.rendererGeneration === 'string'
          ? graph.rendererGeneration
          : undefined
    const priorGeneration =
      publisher?.rendererGeneration ?? (isAuthoritative ? this.rendererGeneration : null)
    const publisherStatus = publisher ? publisher.status : this.graphStatus
    if (
      typeof rendererGeneration === 'string' &&
      rendererGeneration === priorGeneration &&
      (publisherStatus !== 'ready' || this.graphStatus !== 'ready')
    ) {
      throw new Error('Runtime graph publisher belongs to a superseded renderer generation')
    }
    return rendererGeneration
  }

  protected syncWindowGraphGrids(
    windowId: number,
    graph: RuntimeSyncWindowGraph,
    republishedByMain?: boolean
  ): {
    terminalGroupGridSizes?: RuntimeSyncWindowGraph['terminalGroupGridSizes']
    singleGroupWorkspaceGridSize?: RuntimeSyncWindowGraph['singleGroupWorkspaceGridSize']
  } | null {
    if (republishedByMain || !this.windowPublishers.recordGrids(windowId, graph)) {
      return null
    }
    return {
      terminalGroupGridSizes: this.windowPublishers.grids.byGroupId,
      singleGroupWorkspaceGridSize: this.windowPublishers.grids.singleGroupFor(
        this.authoritativeWindowId,
        this.authoritativeWindowId
      )
    }
  }

  protected consumeWindowGraphMobileResync(
    windowId: number,
    mobileSessionTabs: RuntimeSyncWindowGraph['mobileSessionTabs'],
    mobileSessionResyncWorktrees: Set<string>
  ): void {
    if (windowId === HEADLESS_RUNTIME_WINDOW_ID) {
      return
    }
    const incomingMobileWorktrees =
      mobileSessionTabs !== undefined
        ? new Set(mobileSessionTabs.map((snapshot) => snapshot.worktree))
        : null
    this.windowPublishers.consumePendingMobileResync(
      windowId,
      incomingMobileWorktrees,
      (worktreeId) => this.mobileSessionTabsByWorktree.has(worktreeId),
      mobileSessionResyncWorktrees
    )
  }

  protected recordWindowGenerationAndStatusEpoch(
    windowId: number,
    isAuthoritative: boolean,
    rendererGeneration: string | null | undefined
  ): string | null {
    this.windowPublishers.recordGeneration(this.windowPublishers.get(windowId), rendererGeneration)
    if (isAuthoritative && rendererGeneration !== undefined) {
      this.rendererGeneration = rendererGeneration
    }
    return (
      rendererGeneration ??
      (isAuthoritative
        ? this.rendererGeneration
        : (this.windowPublishers.get(windowId)?.rendererGeneration ?? null))
    )
  }

  protected readonly headlessGraphSeq = { value: 0 }

  protected buildWindowGraphSyncReply(args: {
    windowId: number
    graph: RuntimeSyncWindowGraph
    options?: { includeAgentSenders?: boolean; republishedByMain?: boolean }
    mobileSessionResyncWorktrees: ReadonlySet<string>
  }): () => RuntimeSyncWindowGraphResult | Promise<RuntimeSyncWindowGraphResult> {
    const { windowId, graph, options, mobileSessionResyncWorktrees } = args
    const omitSenders =
      options?.includeAgentSenders === false || windowId === HEADLESS_RUNTIME_WINDOW_ID
    return this.windowPublishers.buildGraphReply({
      windowId,
      republishedByMain: options?.republishedByMain,
      headlessSeq: this.headlessGraphSeq,
      isCurrentState: () => ({
        authoritativeWindowId: this.authoritativeWindowId,
        graphStatus: this.graphStatus
      }),
      withPreparedSenders: omitSenders
        ? undefined
        : (consume) => this.agentProjections.senders.withPreparedPublication(consume),
      buildPayload: () => {
        warmBundledMobileWebBundle()
        const nativeChatLaunchDraftResolutions =
          this.getNativeChatLaunchDraftResolutionClientEventSnapshot().map(
            ({ tabId, text, createdAt }) => ({ tabId, text, createdAt })
          )
        return {
          ...this.getStatus(),
          ...(omitSenders ? {} : this.agentSenderGraphReply(graph.agentSenderBase)),
          ...this.agentProjections.orchestrationReply.since(graph.agentOrchestrationBase),
          ...(nativeChatLaunchDraftResolutions.length > 0
            ? { nativeChatLaunchDraftResolutions }
            : {}),
          ...(mobileSessionResyncWorktrees.size > 0
            ? { mobileSessionResyncWorktrees: [...mobileSessionResyncWorktrees] }
            : {})
        }
      }
    })
  }
}
