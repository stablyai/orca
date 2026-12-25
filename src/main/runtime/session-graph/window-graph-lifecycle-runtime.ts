import type { OrcaRuntimeWithResolveExitWaiters as ResolveExitWaitersMethods } from '../terminal/wait/terminal-wait-settlements'
import type { OrcaRuntimeWithBindPtyIncarnationHandle as BindPtyIncarnationHandleMethods } from '../terminal/identity/terminal-handle-bindings'
import type { OrcaRuntimeWithGetPtyRecordForPaneKey as GetPtyRecordForPaneKeyMethods } from '../orchestration/mailbox/routing/terminal-pane-mail-routing'
import type { OrcaRuntimeWithMarkPtyLivenessUnverifiable as MarkPtyLivenessUnverifiableMethods } from '../terminal/layout/terminal-input-floor'
import type { OrcaRuntimeWithRecordPtyWorktree as RecordPtyWorktreeMethods } from '../terminal/identity/pty-worktree-record'
import type { OrcaRuntimeWithRefreshFloatingWorkspacePtyLiveness as RefreshFloatingWorkspacePtyLivenessMethods } from '../terminal/lifecycle/floating-session-liveness'
import type { OrcaRuntimeWithScheduleMobileSessionTabsChanged as ScheduleMobileSessionTabsChangedMethods } from '../session-tabs/publication/session-tabs-change-publication'
import type { OrcaRuntimeWithSyncMobileSessionTabs as SyncMobileSessionTabsMethods } from '../session-tabs/restoration/mobile-session-reconciliation'
import { SessionTabsInventoryPublication } from '../session-tabs/inventory/session-tabs-inventory-publication'
import { OrcaRuntimeWithNotifySshStateChanged } from '../workspaces/workspace-host-notifications'
import type { ReportedWorkspaceView } from '../../../shared/workspace-layout/workspace-layout-reported-view'
import type { SessionTitlePublishers } from '../session-tabs/publication/session-title-publisher'
import { startedMainTerminalSurfaces } from '../terminal/surface/main-terminal-surfaces'
import { RendererStatusBatches } from './renderer-status-batches'
import { RendererStatusMembership } from './renderer-status-membership'
import { WindowGraphLifecycle } from './window-graph-lifecycle'
import { WindowGraphSyncReplies } from './window-graph-sync-replies'
import { windowStatusReplicaPool } from './window-status-replica-pool'
import { saveWindowlessTerminals } from './windowless-terminal-handoff'

export abstract class OrcaRuntimeWithWindowGraphLifecycle extends OrcaRuntimeWithNotifySshStateChanged {
  protected readonly sessionTabsInventoryPublication = new SessionTabsInventoryPublication({
    getGraphStatus: () => this.graphStatus,
    getRendererGraphEpoch: () => this.rendererGraphEpoch
  })

  protected abstract readonly sessionTitles: SessionTitlePublishers
  protected abstract clearPtyIncarnationHandles(): void
  protected abstract invalidatePtyIncarnationHandle(ptyId: string): void
  protected abstract refreshWritableFlags(): void
  protected abstract rememberDetachedPreAllocatedLeaves(): void
  protected abstract windowGraphReady(wasReady: boolean): void
  protected abstract windowReloadCancelled(wasReady: boolean, restored: boolean): void
  protected abstract hasTerminalStatusListeners(): boolean
  protected abstract releaseAgentSenderHistoryIfUnobserved(): void
  protected abstract republishMobileSessionTabsSnapshot(worktreeId: string): void

  readonly graphLifecycle = new WindowGraphLifecycle({
    authority: this.graphAuthority,
    terminals: {
      identity: this.terminalIdentity,
      adoptPreAllocatedHandle: (leaf) => this.adoptPreAllocatedHandle(leaf),
      reconcileIncarnationHandles: () => this.reconcilePtyIncarnationHandles(),
      invalidateIncarnationHandle: (ptyId) => this.invalidatePtyIncarnationHandle(ptyId),
      rememberDetachedLeaves: () => this.rememberDetachedPreAllocatedLeaves(),
      refreshWritable: () => this.refreshWritableFlags(),
      clearLeafIndex: () => this.leavesByPtyId.clear(),
      clearIncarnationHandles: () => this.clearPtyIncarnationHandles(),
      rejectRendererWaiters: () =>
        this.terminalWaiters.rejectRendererBound('terminal_handle_stale'),
      setSideEffectConsumerAvailable: (available) =>
        this.terminalSideEffects.setConsumerAvailable(available)
    },
    tabLists: {
      inventory: this.sessionTabsInventoryPublication,
      snapshots: this.mobileSessionTabsByWorktree,
      acceptedRendererSnapshots: this.acceptedRendererMobileSnapshotByWorktree,
      titles: {
        capture: () => this.sessionTitles.capture(),
        republishChanges: (...changes) => this.sessionTitles.republishChanges(...changes)
      },
      republish: (worktreeId) => this.republishMobileSessionTabsSnapshot(worktreeId),
      scheduleChanged: (worktreeId) => this.scheduleMobileSessionTabsChanged(worktreeId),
      releaseSenderHistoryIfUnobserved: () => this.releaseAgentSenderHistoryIfUnobserved()
    },
    statusReplicas: () => windowStatusReplicaPool(this),
    startedSurfaces: () => startedMainTerminalSurfaces(this),
    saveWindowlessTerminals: () =>
      saveWindowlessTerminals({
        getStore: () => this.store,
        ptys: this.ptysById,
        tabIdOf: (pty) => this.paneOfPty(pty).tabId,
        sessionHostOf: (worktreeId) => this.getWorkspaceSessionHostIdForWorktree(worktreeId)
      }),
    graphReady: (wasReady) => this.windowGraphReady(wasReady),
    reloadCancelled: (...outcome) => this.windowReloadCancelled(...outcome)
  })

  readonly rendererStatusBatches = new RendererStatusBatches({
    authority: this.graphAuthority,
    snapshots: this.mobileSessionTabsByWorktree,
    statusReplicas: () => windowStatusReplicaPool(this),
    hasTerminalStatusListeners: () => this.hasTerminalStatusListeners(),
    scheduleTabsChanged: (worktreeId) => this.scheduleMobileSessionTabsChanged(worktreeId)
  })

  protected readonly rendererStatusMembership = new RendererStatusMembership({
    terminals: this.terminalIdentity,
    snapshots: this.mobileSessionTabsByWorktree,
    acceptedRendererSnapshots: this.acceptedRendererMobileSnapshotByWorktree,
    getLeafKey: (tabId, leafId) => this.getLeafKey(tabId, leafId),
    statusReplicas: () => windowStatusReplicaPool(this),
    captureMainOwnership: () => this.captureMainOwnership(),
    mainOwnedWorkspaces: () => startedMainTerminalSurfaces(this)?.ownedWorkspaces() ?? null
  })

  protected readonly graphSyncReplies = new WindowGraphSyncReplies({
    authority: this.graphAuthority,
    projections: this.agentProjections,
    getStatus: () => this.getStatus(),
    launchDraftResolutions: () => this.getNativeChatLaunchDraftResolutionClientEventSnapshot(),
    senderReply: (base) => this.agentSenderGraphReply(base)
  })

  private readHasPairedRemoteClients: (() => boolean | Promise<boolean>) | null = null

  shouldRelayTerminalBrowserOpens(): boolean {
    return this.graphAuthority.isHeadless
  }

  /** Reports whether this host has any authenticated off-computer paired clients (#74772). */
  setHasPairedRemoteClients(read: () => boolean | Promise<boolean>): void {
    this.readHasPairedRemoteClients = read
  }

  async hasPairedRemoteClients(): Promise<boolean> {
    return (await this.readHasPairedRemoteClients?.()) === true
  }

  attachWindow(windowId: number): void {
    this.graphLifecycle.attachWindow(windowId)
  }

  /** A reloading graph keeps main-created tabs; only an unavailable one cannot hold a run terminal. */
  canOpenRunTerminals(): boolean {
    return this.graphStatus !== 'unavailable'
  }

  isAuthoritativeWindowLive(windowId: number | null): boolean {
    return this.graphAuthority.isWindowLive(windowId)
  }

  protected abstract agentSenderGraphReply(
    ...args: Parameters<ScheduleMobileSessionTabsChangedMethods['agentSenderGraphReply']>
  ): ReturnType<ScheduleMobileSessionTabsChangedMethods['agentSenderGraphReply']>

  protected abstract mainDecidesLiveness(worktreeId: string): boolean

  // Remounts briefly clear ptyId; retain the live handle paired clients still use (#23759).
  protected isLeafRemountingLivePty(
    ptyId: string,
    incomingPtyIds: ReadonlySet<string | null>
  ): boolean {
    return (
      !incomingPtyIds.has(ptyId) &&
      this.leafPtyAbsence.controllerKnowsPtyIsLive(ptyId) &&
      this.getPtyLivenessVerdict(ptyId)?.status !== 'exited'
    )
  }

  /** Main-owned panes do not prove liveness or override certified exits; terminal records decide. */
  protected graphLeafConnected(
    ptyId: string | null,
    worktreeId: string,
    mainDecides = this.mainDecidesLiveness(worktreeId)
  ): boolean {
    if (ptyId === null || this.getPtyLivenessVerdict(ptyId)?.status === 'exited') {
      return false
    }
    return !mainDecides || this.ptysById.get(ptyId)?.connected === true
  }

  /** A report changed what main-owned rows show (session-tabs-inventory.ts). */
  protected abstract mainOwnedViewReported(workspaces: Iterable<string>): void

  /** Whether main, not a window frame, writes this workspace's rows. */
  protected abstract mainWritesSessionRows(worktreeId: string): boolean

  /** mainWritesSessionRows (and mainDecidesLiveness) read once for a loop over many workspaces. */
  protected abstract captureMainOwnership(): (worktreeId: string) => boolean

  /** The window id currently reporting a desktop view for `worktreeId`, if any. */
  windowIdReportingWorkspace(worktreeId: string): number | null {
    return this.graphAuthority.publishers.views.windowIdFor(worktreeId)
  }

  /** Live PTY ids currently registered or mounted in `worktreeId`, for holder lookup when no window resolver is installed. */
  listPtyIdsForWorktree(worktreeId: string): string[] {
    const ids: string[] = []
    for (const pty of this.ptysById.values()) {
      if (pty.worktreeId === worktreeId && pty.connected) {
        ids.push(pty.ptyId)
      }
    }
    return ids
  }

  /** A paired desktop's `layout.reportView`: its reports count until its view or connection closes. */
  reportClientView(
    connectionId: string,
    activeGroupByWorkspace: Readonly<Record<string, string | null>>,
    viewByWorkspace?: Readonly<Record<string, ReportedWorkspaceView>>,
    refresh = false,
    viewId?: string,
    closed = false,
    liveViewIds?: readonly string[]
  ): void {
    if (closed) {
      const affected = this.graphAuthority.publishers.views.dropClientView(connectionId, viewId)
      if (affected.length > 0) {
        this.mainOwnedViewReported(affected)
      }
      return
    }
    const beforeCursor = this.graphAuthority.publishers.views.changeCursor
    if (
      this.graphAuthority.publishers.views.reportFromClient(
        connectionId,
        activeGroupByWorkspace,
        viewByWorkspace,
        refresh,
        viewId,
        liveViewIds
      )
    ) {
      this.registerSubscriptionCleanup(
        `layout-view:${connectionId}`,
        () =>
          this.mainOwnedViewReported(this.graphAuthority.publishers.views.dropClient(connectionId)),
        connectionId
      )
    }
    const changed = this.graphAuthority.publishers.views.changedWorkspacesSince(beforeCursor)
    this.mainOwnedViewReported(
      changed ??
        new Set([...Object.keys(activeGroupByWorkspace), ...Object.keys(viewByWorkspace ?? {})])
    )
  }

  protected editorOpenGroupFor(worktreeId: string): string | undefined {
    return this.graphAuthority.publishers.views.groupFor(
      worktreeId,
      this.graphAuthority.hasHostWindow(),
      () => {
        const hostId = this.tryGetWorkspaceSessionHostIdForWorktree(worktreeId)
        return hostId
          ? this.store?.getWorkspaceSession?.(hostId)?.activeGroupIdByWorktree?.[worktreeId]
          : undefined
      }
    )
  }

  protected abstract adoptFirstPtyForLeafHandle(
    ...args: Parameters<BindPtyIncarnationHandleMethods['adoptFirstPtyForLeafHandle']>
  ): ReturnType<BindPtyIncarnationHandleMethods['adoptFirstPtyForLeafHandle']>

  protected abstract adoptPreAllocatedHandle(
    ...args: Parameters<BindPtyIncarnationHandleMethods['adoptPreAllocatedHandle']>
  ): ReturnType<BindPtyIncarnationHandleMethods['adoptPreAllocatedHandle']>

  protected abstract deliverPendingMessagesForPty(
    ...args: Parameters<ResolveExitWaitersMethods['deliverPendingMessagesForPty']>
  ): ReturnType<ResolveExitWaitersMethods['deliverPendingMessagesForPty']>

  abstract getPtyLivenessVerdict(
    ...args: Parameters<MarkPtyLivenessUnverifiableMethods['getPtyLivenessVerdict']>
  ): ReturnType<MarkPtyLivenessUnverifiableMethods['getPtyLivenessVerdict']>

  protected abstract invalidateLeafHandle(
    ...args: Parameters<BindPtyIncarnationHandleMethods['invalidateLeafHandle']>
  ): ReturnType<BindPtyIncarnationHandleMethods['invalidateLeafHandle']>

  protected abstract makeRuntimePaneKey(
    ...args: Parameters<RecordPtyWorktreeMethods['makeRuntimePaneKey']>
  ): ReturnType<RecordPtyWorktreeMethods['makeRuntimePaneKey']>

  protected abstract nextTitleObservationSequence(
    ...args: Parameters<GetPtyRecordForPaneKeyMethods['nextTitleObservationSequence']>
  ): ReturnType<GetPtyRecordForPaneKeyMethods['nextTitleObservationSequence']>

  protected abstract rebuildLeafPtyIndex(
    ...args: Parameters<RefreshFloatingWorkspacePtyLivenessMethods['rebuildLeafPtyIndex']>
  ): ReturnType<RefreshFloatingWorkspacePtyLivenessMethods['rebuildLeafPtyIndex']>

  protected abstract reconcilePtyIncarnationHandles(
    ...args: Parameters<BindPtyIncarnationHandleMethods['reconcilePtyIncarnationHandles']>
  ): ReturnType<BindPtyIncarnationHandleMethods['reconcilePtyIncarnationHandles']>

  protected abstract recordPtyWorktree(
    ...args: Parameters<RecordPtyWorktreeMethods['recordPtyWorktree']>
  ): ReturnType<RecordPtyWorktreeMethods['recordPtyWorktree']>

  protected abstract followExportedPaneKeys(): void

  protected abstract scheduleMobileSessionTabsChanged(
    ...args: Parameters<ScheduleMobileSessionTabsChangedMethods['scheduleMobileSessionTabsChanged']>
  ): ReturnType<ScheduleMobileSessionTabsChangedMethods['scheduleMobileSessionTabsChanged']>

  protected abstract syncMobileSessionTabs(
    ...args: Parameters<SyncMobileSessionTabsMethods['syncMobileSessionTabs']>
  ): ReturnType<SyncMobileSessionTabsMethods['syncMobileSessionTabs']>

  protected abstract emitAbsorbedMobileSessionAliases(
    absorbedAliases: ReadonlyMap<string, readonly string[]>,
    changedWorktrees: Set<string>
  ): void
}
