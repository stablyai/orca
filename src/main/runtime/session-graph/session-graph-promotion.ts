import type { OrcaRuntimeWithResolveExitWaiters as ResolveExitWaitersMethods } from '../terminal/wait/terminal-wait-settlements'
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
import {
  runWithOffMainMobileBatch,
  type WindowGraphSyncGate
} from '../session-tabs/restoration/mobile-session-reconciliation-helpers'
import type {
  RuntimeRendererSyncWindowGraph,
  RuntimeSyncWindowGraph
} from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { PreparedMobileSessionTabsBatch } from '../session-tabs/restoration/mobile-session-reconciliation-batch'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { ActiveGroupViewFacts } from '../view-facts/active-group-view-facts'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import type { RuntimePtyWorktreeRecord } from '../terminal/records/runtime-terminal-state-records'
import type { SessionTitleAuthority } from '../session-tabs/publication/session-title-publisher'
import {
  changedRelayKeys,
  forgetDesktopRelayKeys
} from '../../../shared/workspace-session/desktop-relay-ownership'

export abstract class OrcaRuntimeWithAttachWindow extends OrcaRuntimeWithNotifySshStateChanged {
  protected abstract captureSessionTitleAuthority(): SessionTitleAuthority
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
  protected graphLeafConnected(ptyId: string | null, worktreeId: string): boolean {
    if (ptyId === null || this.getPtyLivenessVerdict(ptyId)?.status === 'exited') {
      return false
    }
    return !this.mainDecidesLiveness(worktreeId) || this.ptysById.get(ptyId)?.connected === true
  }

  /** The group each workspace shows, as the attached window last reported it (syncWindowGraph). */
  protected readonly activeGroupViewFacts = new ActiveGroupViewFacts()

  /** A paired desktop's `layout.reportView`: its reports count until its connection closes. */
  reportClientView(
    connectionId: string,
    activeGroupByWorkspace: Readonly<Record<string, string | null>>,
    refresh = false
  ): void {
    if (this.activeGroupViewFacts.mergeFromClient(connectionId, activeGroupByWorkspace, refresh)) {
      this.registerSubscriptionCleanup(
        `layout-view:${connectionId}`,
        () => this.activeGroupViewFacts.dropClient(connectionId),
        connectionId
      )
    }
  }

  protected editorOpenGroupFor(worktreeId: string): string | undefined {
    return this.activeGroupViewFacts.groupFor(worktreeId, () => {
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

  protected abstract prepareMobileSessionTabsBatch(
    ...args: Parameters<SyncMobileSessionTabsMethods['prepareMobileSessionTabsBatch']>
  ): ReturnType<SyncMobileSessionTabsMethods['prepareMobileSessionTabsBatch']>

  protected abstract releasePreparedMobileSessionTabsBatch(
    ...args: Parameters<SyncMobileSessionTabsMethods['releasePreparedMobileSessionTabsBatch']>
  ): ReturnType<SyncMobileSessionTabsMethods['releasePreparedMobileSessionTabsBatch']>

  private readonly windowGraphSyncGate: WindowGraphSyncGate = { pending: null }

  protected abstract withMainSurfaces(
    windowId: number,
    graph: RuntimeSyncWindowGraph
  ): RuntimeSyncWindowGraph

  protected runWindowGraphWithMobileBatch<T>(
    windowId: number,
    graph: RuntimeSyncWindowGraph | RuntimeRendererSyncWindowGraph,
    run: (prepared: PreparedMobileSessionTabsBatch | undefined) => Promise<T> | T
  ): Promise<T> {
    return runWithOffMainMobileBatch(
      this.windowGraphSyncGate,
      windowId,
      graph,
      (id, next) => this.withMainSurfaces(id, next),
      (id, snapshots, published, generation) =>
        this.prepareMobileSessionTabsBatch(id, snapshots, published, generation),
      (batch) => this.releasePreparedMobileSessionTabsBatch(batch),
      run
    )
  }

  protected abstract syncMobileSessionTabs(
    ...args: Parameters<SyncMobileSessionTabsMethods['syncMobileSessionTabs']>
  ): ReturnType<SyncMobileSessionTabsMethods['syncMobileSessionTabs']>

  attachWindow(windowId: number): void {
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
      this.beginGraphReload(windowId)
      return
    }
    if (this.authoritativeWindowId === null) {
      // Every windowless gap needs handoff: promoted serve windows can close while new PTYs arrive.
      this.persistWindowlessPtyBindingsForDesktopAttach()
      this.authoritativeWindowId = windowId
    }
  }

  protected persistWindowlessPtyBindingsForDesktopAttach(): void {
    if (!this.store?.getWorkspaceSession || !this.store.setWorkspaceSession) {
      return
    }
    const partitions = new Map<
      ExecutionHostId,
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
      ]
      const remoteSessionIdsByTabId = { ...session.remoteSessionIdsByTabId }
      for (const { pty, tabId } of ptys) {
        if (pty.connectionId && tabId) {
          remoteSessionIdsByTabId[tabId] = pty.ptyId
        }
      }

      this.store.setWorkspaceSession(
        {
          ...forgetDesktopRelayKeys(
            session,
            changedRelayKeys(
              session.remoteSessionIdsByTabId,
              remoteSessionIdsByTabId,
              ptys.flatMap(({ tabId }) => (tabId ? [tabId] : []))
            )
          ),
          activeWorktreeIdsOnShutdown,
          ...(activeConnectionIdsAtShutdown.length > 0 ? { activeConnectionIdsAtShutdown } : {}),
          ...(Object.keys(remoteSessionIdsByTabId).length > 0 ? { remoteSessionIdsByTabId } : {})
        },
        hostId
      )
    }
  }
}
