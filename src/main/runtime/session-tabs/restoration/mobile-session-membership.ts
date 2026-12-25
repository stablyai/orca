import { SessionTitlePublishers } from '../publication/session-title-publisher'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import type { OrcaRuntimeWithBuildPtyTerminalSummary as PtyTerminalSummaryMethods } from '../../terminal/query/pty-terminal-summary'
import type { OrcaRuntimeWithBindPtyIncarnationHandle as BindPtyIncarnationHandleMethods } from '../../terminal/identity/terminal-handle-bindings'
import { tabListOfPty, toWireTabList } from '../person/person-workspace-target'
import type { SessionTabListName } from '../../client/navigation/client-session-tab-selection'
import type { MobileSessionTabSubscription } from '../../construction/runtime-identity-state'
import type { OrcaRuntimeWithScheduleMobileSessionTabsChanged as SessionTabsPublication } from '../publication/session-tabs-change-publication'
import type { OrcaRuntimeWithPruneMobileSessionTabGroupLayout as SessionTabsProjection } from '../../session-lifecycle/projection/prune-mobile-session-tab-group-layout'
import { PtyBackedSessionPublication } from '../publication/pty-backed-session-publication'
import { TerminalSurfaceRetirements } from '../terminal-retirement/terminal-surface-retirements'
import { StatusTabListLookup } from './status-tab-list-lookup'
import { OrcaRuntimeWithHydrateHeadlessMobileSessionTabsFromWorkspaceSession } from './mobile-session-hydration'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { TabListRef } from '../../../bots/team-share/teammate-rules'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { touchMobileSessionStatus } from './mobile-session-status-touch'

export abstract class OrcaRuntimeWithTouchMobileSessionTabsForWorktree extends OrcaRuntimeWithHydrateHeadlessMobileSessionTabsFromWorkspaceSession {
  protected abstract createMobileSessionTabsDelivery(): ReturnType<
    SessionTabsPublication['createMobileSessionTabsDelivery']
  >

  protected abstract toMobileSessionTabsResult(
    ...args: Parameters<SessionTabsProjection['toMobileSessionTabsResult']>
  ): ReturnType<SessionTabsProjection['toMobileSessionTabsResult']>

  protected abstract selectMobileSessionTabsListeners(
    worktree?: string,
    clientNavigationId?: string,
    candidates?: Iterable<MobileSessionTabSubscription>,
    list?: SessionTabListName
  ): MobileSessionTabSubscription[]

  abstract getTerminalPtyIdForHandle(handle: string): string | null
  protected abstract getPtyRecordForPaneKey(paneKey: string): RuntimePtyWorktreeRecord | null
  protected abstract hasPaneStatusListeners(paneKey: string): boolean
  protected abstract hasTerminalStatusListeners(): boolean

  abstract getTerminalWorktreeIdForPaneKey(paneKey: string): string | null

  protected readonly ptyBackedSessionTabs = new PtyBackedSessionPublication({
    isSurfaceAllowed: (...surface) => this.sessionSurfaceMembership.isAllowed(...surface),
    getSnapshot: (worktreeId) => this.mobileSessionTabsByWorktree.get(worktreeId),
    getDisplayRecord: (pty) => this.getPtyDisplayRecord(pty),
    getManualTitle: (pty) => this.getPtyManualTitle(pty),
    getWorkspaceSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
    storeSnapshot: (worktreeId, snapshot) => this.storeMobileSessionSnapshot(worktreeId, snapshot),
    notifyTabsChanged: (worktreeId) => this.notifyMobileSessionTabsChanged(worktreeId)
  })

  protected readonly sessionTitles = new SessionTitlePublishers({
    getGraphStatus: () => this.graphStatus,
    getWindowId: () => this.authoritativeWindowId,
    getRendererGeneration: () => this.rendererGeneration,
    hasAuthoritativeWindow: () => this.hasAuthoritativeWindow(),
    isCurrentPublisher: (...publisher) => this.windowPublishers.isCurrentPublisher(...publisher),
    getRows: () => this.mobileSessionTabsByWorktree,
    getAcceptedWindowRows: () => this.acceptedRendererMobileSnapshotByWorktree,
    mainWritesRows: (worktreeId) => this.mainWritesSessionRows(worktreeId),
    captureMainOwnership: () => this.captureMainOwnership(),
    mainHasStarted: () => startedMainTerminalSurfaces(this) !== null,
    touchTabList: (list) => this.touchSessionTabList(list)
  })

  protected readonly terminalSurfaceRetirements = new TerminalSurfaceRetirements({
    getStore: () => this.store,
    getSessionHostId: (worktreeId) => this.tryGetWorkspaceSessionHostIdForWorktree(worktreeId),
    getTerminalHandle: (ptyId) =>
      this.handleByPtyId.get(ptyId) ?? this.findHandleForPtyRecord(ptyId) ?? undefined,
    getSnapshots: () => this.mobileSessionTabsByWorktree,
    getTopologyRevisions: () => this.terminalTopologyRevisionByRepoId,
    storeSnapshot: (worktreeId, snapshot) => this.storeMobileSessionSnapshot(worktreeId, snapshot),
    notifyTabsChanged: (worktreeId) => this.notifyMobileSessionTabsChanged(worktreeId),
    notePaneExited: (...exit) => this.notePaneExited(...exit)
  })

  private readonly statusTabLists = new StatusTabListLookup({
    getBots: () => this.store?.getBots?.() ?? [],
    getChatPerson: (sessionId) => this.chatTabPerson(sessionId),
    getPtyIdForHandle: (handle) => this.getTerminalPtyIdForHandle(handle),
    getPty: (ptyId) => this.ptysById.get(ptyId),
    getPtyForPane: (paneKey) => this.getPtyRecordForPaneKey(paneKey),
    getWorktreeIdForPane: (paneKey) => this.getTerminalWorktreeIdForPaneKey(paneKey),
    getSnapshots: () => this.mobileSessionTabsByWorktree
  })

  protected abstract notePaneExited(paneKey: string, exitCode: number, ptyId: string): void

  /** `ref` is the terminal whose title changed or the pane key whose start facts did. */
  protected abstract markPaneLiveTitlesDirty(ref: string): void

  protected abstract getPtyManualTitle(
    ...args: Parameters<PtyTerminalSummaryMethods['getPtyManualTitle']>
  ): ReturnType<PtyTerminalSummaryMethods['getPtyManualTitle']>

  protected abstract findHandleForPtyRecord(
    ...args: Parameters<BindPtyIncarnationHandleMethods['findHandleForPtyRecord']>
  ): ReturnType<BindPtyIncarnationHandleMethods['findHandleForPtyRecord']>

  /** A workspace's chat tabs, from the tab state alone: no PTY inventory, which only terminal tabs need.
   *  Bot reads (chats tree, Activity, Look around) ask this for a bot home, which has no terminals. */
  async listChatSessionTabs(worktreeId: string): Promise<{ sessionId: string; title: string }[]> {
    this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, {
      allowAttachedWindow: true,
      onlyRuntimeOwnedTerminals: true
    })
    this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId)
    const snapshot = await this.getMobileSessionTabsForWorktree(worktreeId, undefined, {
      includeAgentSenders: false
    })
    return snapshot.tabs.flatMap((tab) =>
      tab.type === 'agent-session' ? [{ sessionId: tab.sessionId, title: tab.title }] : []
    )
  }

  /** The RPC server owns the pairing key clients authenticate this host by. */
  setAgentSenderPeerKey(read: () => string | null): void {
    this.agentProjections.setPeerKey(read)
  }

  /** Republish only worktrees whose sender scope differs from the one their last frame carried. */
  async refreshAgentSenderAssociations(): Promise<void> {
    const listeners = this.selectMobileSessionTabsListeners()
    if (listeners.length === 0) {
      return
    }
    await this.agentProjections.senders.withPreparedPublication(() => {
      const changed = this.agentProjections.senders.changedScopes(
        this.mobileSessionTabsByWorktree.keys()
      )
      for (const worktreeId of changed) {
        // A teammate's own workspace is listened to as their Home, by their devices.
        const wire = toWireTabList({ worktree: worktreeId })
        const heard = this.selectMobileSessionTabsListeners(
          wire.frame.worktree,
          undefined,
          listeners,
          wire.list
        )
        if (heard.length > 0) {
          // Sender scope is carried by the host's snapshot frames alone.
          this.touchSessionTabList({ workspaceId: worktreeId, holder: undefined })
        }
      }
    })
  }

  /** The one touch for a tab list that reads differently. A teammate's own list redraws alone; the
   *  host's bumps snapshotVersion before emitting (coalesced and owed until a client frame unless
   *  immediate), and clients discard re-emits at the same version. */
  touchSessionTabList(
    list: TabListRef,
    options: {
      immediate?: boolean
      statusPaneKeys?: readonly string[]
      terminalOnly?: boolean
    } = {}
  ): void {
    const worktreeId = tabListOfPty({ worktreeId: list.workspaceId, holder: list.holder })
    const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    if (!snapshot) {
      return
    }
    if (!options.immediate && snapshot.worktree === worktreeId) {
      const listened = options.terminalOnly
        ? this.hasTerminalStatusListeners()
        : options.statusPaneKeys
          ? options.statusPaneKeys.some((paneKey) => this.hasPaneStatusListeners(paneKey))
          : this.mobileSessionTabListeners.size > 0
      touchMobileSessionStatus(worktreeId, listened, {
        heartbeat: this.mobileSessionTabsAgentStatusHeartbeat,
        snapshots: this.mobileSessionTabsByWorktree,
        schedule: (id) => this.scheduleMobileSessionTabsChanged(id)
      })
      return
    }
    if (options.terminalOnly && !this.hasTerminalStatusListeners()) {
      this.mobileSessionTabsByWorktree.oweUnpublishedVersion(worktreeId)
      return
    }
    this.mobileSessionTabsAgentStatusHeartbeat.observeWorktreeRefresh(worktreeId)
    this.bumpMobileSessionSnapshotVersion(worktreeId, snapshot)
    if (options.immediate) {
      // Emit structural exits immediately; coalesce ready flips with spawn graph updates.
      this.notifyMobileSessionTabsChanged(worktreeId)
      return
    }
    // Coalesce spinner-driven title/status bursts instead of broadcasting every version.
    this.scheduleMobileSessionTabsChanged(worktreeId)
  }

  /** Pays a deferred status bump before a stored snapshot is projected: at most one store per owed bump. */
  protected settleOwedMobileSessionSnapshotVersion(
    snapshot: RuntimeMobileSessionTabsSnapshot
  ): RuntimeMobileSessionTabsSnapshot {
    const worktreeId = snapshot.worktree
    if (this.mobileSessionTabsByWorktree.get(worktreeId) !== snapshot) {
      return snapshot
    }
    return (
      this.mobileSessionTabsByWorktree.payOwedVersion(worktreeId, () =>
        this.bumpMobileSessionSnapshotVersion(worktreeId, snapshot)
      ) ?? snapshot
    )
  }

  /** Agent status reads stale on a timer, so the host's list refreshes while a hook is alive. A
   *  teammate's terminal row shows no agent status: their list has nothing to refresh. */
  scheduleSessionTabListAgentStatusHeartbeat(list: TabListRef, paneKey?: string): void {
    if (
      list.holder ||
      (paneKey === undefined
        ? this.mobileSessionTabListeners.size === 0
        : !this.hasPaneStatusListeners(paneKey))
    ) {
      return
    }
    this.mobileSessionTabsAgentStatusHeartbeat.scheduleWorktreeHeartbeat(list.workspaceId)
  }

  getStatusTabList(identity: Parameters<StatusTabListLookup['find']>[0]): TabListRef | null {
    return this.statusTabLists.find(identity)
  }

  protected touchMobileSessionSnapshotsForPty(
    ptyId: string,
    options: { immediate?: boolean } = {}
  ): void {
    // All visible title/foreground/bind updates pass here; apply phone pane-title rules consistently.
    this.markPaneLiveTitlesDirty(ptyId)
    // Copy: a touch can re-store a snapshot and rewrite this PTY's index entry.
    for (const worktreeId of Array.from(
      this.mobileSessionTabsByWorktree.worktreeIdsForPty(ptyId)
    )) {
      this.touchSessionTabList(
        { workspaceId: worktreeId, holder: undefined },
        { ...options, terminalOnly: true }
      )
    }
  }
}
