import type { OrcaRuntimeWithResolveExitWaiters as ResolveExitWaitersMethods } from '../terminal/wait/terminal-wait-settlements'
import type { WorkspaceSessionPartitionId } from '../../../shared/workspace-session/teammate-homes-session-partition'
import type { OrcaRuntimeWithHasTerminalsForWorktree as HasTerminalsForWorktreeMethods } from './session-graph-reload-lifecycle'
import type { OrcaRuntimeWithBindPtyIncarnationHandle as BindPtyIncarnationHandleMethods } from '../terminal/identity/terminal-handle-bindings'
import type { OrcaRuntimeWithCollectMobileVisibleGraphChangedWorktrees as CollectMobileVisibleGraphChangedWorktreesMethods } from '../session-tabs/inventory/session-tabs-inventory'
import type { OrcaRuntimeWithGetPtyRecordForPaneKey as GetPtyRecordForPaneKeyMethods } from '../orchestration/mailbox/routing/terminal-pane-mail-routing'
import type { OrcaRuntimeWithMarkPtyLivenessUnverifiable as MarkPtyLivenessUnverifiableMethods } from '../terminal/layout/terminal-input-floor'
import type { OrcaRuntimeWithRecordPtyWorktree as RecordPtyWorktreeMethods } from '../terminal/identity/pty-worktree-record'
import type { RuntimeSessionTabsInventoryPublication as SessionTabsInventoryPublicationMethods } from '../session-tabs/inventory/session-tabs-inventory-publication'
import type { OrcaRuntimeWithRefreshFloatingWorkspacePtyLiveness as RefreshFloatingWorkspacePtyLivenessMethods } from '../terminal/lifecycle/floating-session-liveness'
import type { OrcaRuntimeWithTouchMobileSessionTabsForWorktree as TouchMobileSessionTabsForWorktreeMethods } from '../session-tabs/restoration/mobile-session-membership'
import type { OrcaRuntimeWithScheduleMobileSessionTabsChanged as ScheduleMobileSessionTabsChangedMethods } from '../session-tabs/publication/session-tabs-change-publication'
import type { OrcaRuntimeWithSyncMobileSessionTabs as SyncMobileSessionTabsMethods } from '../session-tabs/restoration/mobile-session-reconciliation'
import { OrcaRuntimeWithNotifySshStateChanged } from '../workspaces/workspace-host-notifications'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { ReportedWorkspaceView } from '../../../shared/workspace-layout/workspace-layout-reported-view'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import type { RuntimePtyWorktreeRecord } from '../terminal/records/runtime-terminal-state-records'
import type {
  ScopedSessionTitleAuthority,
  SessionTitleAuthority
} from '../session-tabs/publication/session-title-publisher'
import { isDirectSshReconnectTarget } from '../../ssh/host-server/ssh-host-server-status'
import {
  changedRelayKeys,
  forgetDesktopRelayKeys
} from '../../../shared/workspace-session/desktop-relay-ownership'

export abstract class OrcaRuntimeWithAttachWindow extends OrcaRuntimeWithNotifySshStateChanged {
  protected abstract captureSessionTitleAuthority(): SessionTitleAuthority
  protected abstract beginScopedSessionTitleAuthority(
    windowId: number,
    rendererGeneration: string | null | undefined
  ): ScopedSessionTitleAuthority | null
  protected abstract republishSessionTitleAuthorityChanges(
    before: SessionTitleAuthority,
    alreadyChanged?: ReadonlySet<string>
  ): void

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
      this.controllerKnowsPtyIsLive(ptyId) &&
      this.getPtyLivenessVerdict(ptyId)?.status !== 'exited'
    )
  }

  /** Main-owned panes do not prove liveness or override certified exits; terminal records decide (L80). */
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

  /** Layout-owner builds: main, not a window frame, writes this workspace's rows. */
  protected abstract mainWritesSessionRows(worktreeId: string): boolean

  /** mainWritesSessionRows (and mainDecidesLiveness) read once for a loop over many workspaces. */
  protected abstract captureMainOwnership(): (worktreeId: string) => boolean

  protected hasHostWindow(): boolean {
    if (
      this.authoritativeWindowId !== null &&
      this.authoritativeWindowId !== HEADLESS_RUNTIME_WINDOW_ID
    ) {
      return true
    }
    return this.windowPublishers.entries.size > 0
  }

  /** The window id currently reporting a desktop view for `worktreeId`, if any. */
  windowIdReportingWorkspace(worktreeId: string): number | null {
    return this.windowPublishers.views.windowIdFor(worktreeId)
  }

  /** Live PTY ids currently registered or mounted in `worktreeId`, for pre-O1 holder lookup. */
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
      const affected = this.windowPublishers.views.dropClientView(connectionId, viewId)
      if (affected.length > 0) {
        this.mainOwnedViewReported(affected)
      }
      return
    }
    const beforeCursor = this.windowPublishers.views.changeCursor
    if (
      this.windowPublishers.views.reportFromClient(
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
        () => this.mainOwnedViewReported(this.windowPublishers.views.dropClient(connectionId)),
        connectionId
      )
    }
    const changed = this.windowPublishers.views.changedWorkspacesSince(beforeCursor)
    this.mainOwnedViewReported(
      changed ??
        new Set([...Object.keys(activeGroupByWorkspace), ...Object.keys(viewByWorkspace ?? {})])
    )
  }

  protected editorOpenGroupFor(worktreeId: string): string | undefined {
    return this.windowPublishers.views.groupFor(worktreeId, this.hasHostWindow(), () => {
      const hostId = this.tryGetWorkspaceSessionHostIdForWorktree(worktreeId)
      return hostId
        ? this.store?.getWorkspaceSession?.(hostId)?.activeGroupIdByWorktree?.[worktreeId]
        : undefined
    })
  }

  protected abstract beginGraphReload(
    ...args: Parameters<HasTerminalsForWorktreeMethods['beginGraphReload']>
  ): ReturnType<HasTerminalsForWorktreeMethods['beginGraphReload']>

  protected abstract adoptFirstPtyForLeafHandle(
    ...args: Parameters<BindPtyIncarnationHandleMethods['adoptFirstPtyForLeafHandle']>
  ): ReturnType<BindPtyIncarnationHandleMethods['adoptFirstPtyForLeafHandle']>

  protected abstract adoptPreAllocatedHandle(
    ...args: Parameters<BindPtyIncarnationHandleMethods['adoptPreAllocatedHandle']>
  ): ReturnType<BindPtyIncarnationHandleMethods['adoptPreAllocatedHandle']>

  protected abstract collectMobileVisibleGraphChangedWorktrees(
    ...args: Parameters<
      CollectMobileVisibleGraphChangedWorktreesMethods['collectMobileVisibleGraphChangedWorktrees']
    >
  ): ReturnType<
    CollectMobileVisibleGraphChangedWorktreesMethods['collectMobileVisibleGraphChangedWorktrees']
  >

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

  abstract markGraphReady(
    ...args: Parameters<HasTerminalsForWorktreeMethods['markGraphReady']>
  ): ReturnType<HasTerminalsForWorktreeMethods['markGraphReady']>

  protected abstract markSessionTabsInventoryPublished(
    ...args: Parameters<SessionTabsInventoryPublicationMethods['markSessionTabsInventoryPublished']>
  ): ReturnType<SessionTabsInventoryPublicationMethods['markSessionTabsInventoryPublished']>

  protected abstract nextTitleObservationSequence(
    ...args: Parameters<GetPtyRecordForPaneKeyMethods['nextTitleObservationSequence']>
  ): ReturnType<GetPtyRecordForPaneKeyMethods['nextTitleObservationSequence']>

  protected abstract rebuildLeafPtyIndex(
    ...args: Parameters<RefreshFloatingWorkspacePtyLivenessMethods['rebuildLeafPtyIndex']>
  ): ReturnType<RefreshFloatingWorkspacePtyLivenessMethods['rebuildLeafPtyIndex']>

  protected abstract reconcileMobileSessionRetirementFences(
    ...args: Parameters<
      TouchMobileSessionTabsForWorktreeMethods['reconcileMobileSessionRetirementFences']
    >
  ): ReturnType<TouchMobileSessionTabsForWorktreeMethods['reconcileMobileSessionRetirementFences']>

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

  attachWindow(windowId: number): void {
    if (windowId === HEADLESS_RUNTIME_WINDOW_ID) {
      if (this.authoritativeWindowId === null) {
        this.authoritativeWindowId = HEADLESS_RUNTIME_WINDOW_ID
      }
      return
    }
    if (this.authoritativeWindowId === HEADLESS_RUNTIME_WINDOW_ID) {
      if (
        this.pendingHeadlessPromotionWindowId !== null &&
        windowId !== this.pendingHeadlessPromotionWindowId
      ) {
        return
      }
      // Promotion reloads the same owner; transition stale handles before its real window publishes.
      this.persistWindowlessPtyBindingsForDesktopAttach()
      this.pendingHeadlessPromotionWindowId = windowId
      this.authoritativeWindowId = windowId
      this.windowPublishers.ensure(windowId)
      this.beginGraphReload(windowId)
      return
    }
    if (this.authoritativeWindowId === null) {
      // Every windowless gap needs handoff: promoted serve windows can close while new PTYs arrive.
      this.persistWindowlessPtyBindingsForDesktopAttach()
      this.authoritativeWindowId = windowId
    }
    this.windowPublishers.ensure(windowId)
  }

  protected persistWindowlessPtyBindingsForDesktopAttach(): void {
    if (!this.store?.getWorkspaceSession || !this.store.setWorkspaceSession) {
      return
    }
    const partitions = new Map<
      WorkspaceSessionPartitionId,
      {
        session: WorkspaceSessionState
        ptys: { pty: RuntimePtyWorktreeRecord; tabId: string }[]
      }
    >()
    for (const pty of this.ptysById.values()) {
      const tabId = pty.connected ? this.paneOfPty(pty).tabId : null
      if (!pty.connected || !tabId) {
        continue
      }
      const hostId = this.getWorkspaceSessionHostIdForWorktree(pty.worktreeId)
      const session = this.store.getWorkspaceSession(hostId)
      const tab = session.tabsByWorktree[pty.worktreeId]?.find(
        (candidate) => candidate.id === tabId
      )
      if (!tab) {
        continue
      }
      const layoutPtyIds = Object.values(
        session.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId ?? {}
      )
      if (tab.ptyId !== pty.ptyId && !layoutPtyIds.includes(pty.ptyId)) {
        continue
      }
      const partition = partitions.get(hostId) ?? { session, ptys: [] }
      partition.ptys.push({ pty, tabId })
      partitions.set(hostId, partition)
    }

    const sshTargetsById = new Map(
      (this.store.getSshTargets?.() ?? []).map((target) => [target.id, target])
    )
    for (const [hostId, { session, ptys }] of partitions) {
      // Hand windowless SSH PTYs to desktop through their SSH partition, never the local session.
      const activeWorktreeIdsOnShutdown = [
        ...new Set([
          ...(session.activeWorktreeIdsOnShutdown ?? []),
          ...ptys.map(({ pty }) => pty.worktreeId)
        ])
      ]
      const activeConnectionIdsAtShutdown = [
        ...new Set([
          ...(session.activeConnectionIdsAtShutdown ?? []),
          ...ptys
            .map(({ pty }) => pty.connectionId)
            .filter((connectionId): connectionId is string => connectionId !== null)
        ])
      ].filter((id) => isDirectSshReconnectTarget(id, sshTargetsById.get(id)))
      const remoteSessionIdsByTabId = { ...session.remoteSessionIdsByTabId }
      for (const { pty, tabId } of ptys) {
        if (pty.connectionId && tabId) {
          remoteSessionIdsByTabId[tabId] = pty.ptyId
        }
      }

      const { activeConnectionIdsAtShutdown: _prevConnections, ...baseSession } =
        forgetDesktopRelayKeys(
          session,
          changedRelayKeys(
            session.remoteSessionIdsByTabId,
            remoteSessionIdsByTabId,
            ptys.flatMap(({ tabId }) => (tabId ? [tabId] : []))
          )
        )
      this.store.setWorkspaceSession(
        {
          ...baseSession,
          activeWorktreeIdsOnShutdown,
          ...(activeConnectionIdsAtShutdown.length > 0 ? { activeConnectionIdsAtShutdown } : {}),
          ...(Object.keys(remoteSessionIdsByTabId).length > 0 ? { remoteSessionIdsByTabId } : {})
        },
        hostId
      )
    }
  }
}
