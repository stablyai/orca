import type { SessionPtyRecordsRefresh } from './session-pty-records-refresh'
import { HeadlessTabHydration } from './mobile-session-hydration'
import { SessionTabsInventoryReader } from '../inventory/session-tabs-inventory'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import { hasRuntimeBrowserEngineSessionTab } from '../../browser/installation/runtime-browser-commands-factory'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { LocalTerminalCensus } from '../inventory/local-terminal-census'
import type { OrcaRuntimeWithScheduleMobileSessionTabsChanged as ScheduleMobileSessionTabsChangedMethods } from '../publication/session-tabs-change-publication'
import type { OrcaRuntimeWithResolveBrowserNetworkExecutionHostForWorktree as ResolveBrowserNetworkExecutionHostForWorktreeMethods } from '../../terminal/launch/terminal-workspace-scope'
import type { PairedRendererTerminals } from './paired-renderer-terminals'
import type { OrcaRuntimeWithPruneMobileSessionTabGroupLayout as PruneMobileSessionTabGroupLayoutMethods } from '../../session-lifecycle/projection/prune-mobile-session-tab-group-layout'
import { SessionTitlePublishers } from '../publication/session-title-publisher'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import type { OrcaRuntimeWithBuildPtyTerminalSummary as PtyTerminalSummaryMethods } from '../../terminal/query/pty-terminal-summary'
import type { OrcaRuntimeWithBindPtyIncarnationHandle as BindPtyIncarnationHandleMethods } from '../../terminal/identity/terminal-handle-bindings'
import { tabListOfPty } from '../person/person-workspace-target'
import type { SessionTabListName } from '../../client/navigation/client-session-tab-selection'
import type { MobileSessionTabSubscription } from '../../construction/runtime-identity-state'
import type { OrcaRuntimeWithScheduleMobileSessionTabsChanged as SessionTabsPublication } from '../publication/session-tabs-change-publication'
import type { OrcaRuntimeWithPruneMobileSessionTabGroupLayout as SessionTabsProjection } from '../../session-lifecycle/projection/prune-mobile-session-tab-group-layout'
import { PtyBackedSessionPublication } from '../publication/pty-backed-session-publication'
import { TerminalSurfaceRetirements } from '../terminal-retirement/terminal-surface-retirements'
import { StatusTabListLookup } from './status-tab-list-lookup'
import { OrcaRuntimeWithMainSurfaces } from '../../terminal/surface/main-surfaces-runtime'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { TabListRef } from '../../../bots/team-share/teammate-rules'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { touchMobileSessionStatus } from './mobile-session-status-touch'

export abstract class OrcaRuntimeWithTouchMobileSessionTabsForWorktree extends OrcaRuntimeWithMainSurfaces {
  protected abstract getMobileSessionTabsForWorktree(
    ...args: Parameters<ScheduleMobileSessionTabsChangedMethods['getMobileSessionTabsForWorktree']>
  ): ReturnType<ScheduleMobileSessionTabsChangedMethods['getMobileSessionTabsForWorktree']>

  abstract getExplicitSessionWorktreeIdSelector(
    ...args: Parameters<
      ResolveBrowserNetworkExecutionHostForWorktreeMethods['getExplicitSessionWorktreeIdSelector']
    >
  ): ReturnType<
    ResolveBrowserNetworkExecutionHostForWorktreeMethods['getExplicitSessionWorktreeIdSelector']
  >

  protected abstract readonly sessionPtyRecordsRefresh: SessionPtyRecordsRefresh

  protected abstract readonly pairedRendererTerminals: PairedRendererTerminals

  protected abstract collectMobileSessionTabsFrames(
    ...args: Parameters<PruneMobileSessionTabGroupLayoutMethods['collectMobileSessionTabsFrames']>
  ): ReturnType<PruneMobileSessionTabGroupLayoutMethods['collectMobileSessionTabsFrames']>

  protected abstract scheduleMobileSessionTabsChanged(
    ...args: Parameters<ScheduleMobileSessionTabsChangedMethods['scheduleMobileSessionTabsChanged']>
  ): ReturnType<ScheduleMobileSessionTabsChangedMethods['scheduleMobileSessionTabsChanged']>
  protected abstract hasAuthoritativeWindow(): boolean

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

  private readonly headlessTabHydration = new HeadlessTabHydration(
    {
      getStore: () => this.store,
      getSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
      hasAuthoritativeWindow: () => this.hasAuthoritativeWindow(),
      runsBrowserPages: (worktreeId) =>
        Boolean(this.offscreenBrowserBackend) ||
        Boolean(this.agentBrowserBridge?.hasListedServerPopupPages?.(worktreeId)) ||
        (Boolean(worktreeId) &&
          (getRuntimeBrowserPageRegistry(this).pagesOf(worktreeId!).length > 0 ||
            hasRuntimeBrowserEngineSessionTab(worktreeId!))),
      mainWritesRows: (worktreeId) => this.mainWritesSessionRows(worktreeId),
      refreshMainWrittenPages: (worktreeId) => this.refreshRuntimeBrowserPages(worktreeId),
      getRows: (worktreeId) => this.mobileSessionTabsByWorktree.get(worktreeId),
      storeRows: (...rows) => this.storeMobileSessionSnapshot(...rows)
    },
    {
      ptyOwnership: this.sessionPtyOwnership,
      expiredSshPanes: this.expiredSshPaneLeases,
      browserTabRows: this.headlessBrowserTabRows,
      browserTabs: this.headlessBrowserTabs
    }
  )

  readonly sessionTabsInventory = new SessionTabsInventoryReader(
    this.sessionTabsInventoryPublication,
    {
      getKnownWorktreeIds: () => this.getKnownWorkspaceSessionWorktreeIds(),
      hydrateRows: (...rows) => this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(...rows),
      refreshPtyRecords: () => this.sessionPtyRecordsRefresh.refresh(),
      restoreLiveRows: () => this.pairedRendererTerminals.restoreLive(null),
      collectFrames: (clientNavigationId, { includeAgentSenders, ...options }) =>
        this.collectMobileSessionTabsFrames(
          () => this.mobileSessionTabsByWorktree.values(),
          includeAgentSenders,
          clientNavigationId,
          { ...options, coalesce: true }
        ),
      knowsHostOutside: (hostIds) => this.terminalHostScope.knowsHostOutside(hostIds),
      republishAll: () => {
        if (this.mobileSessionTabListeners.size > 0) {
          for (const worktreeId of this.mobileSessionTabsByWorktree.keys()) {
            this.scheduleMobileSessionTabsChanged(worktreeId)
          }
        }
      }
    }
  )

  private readonly localTerminalCensus = new LocalTerminalCensus(
    this.sessionTabsInventoryPublication,
    {
      hasPtyController: () => Boolean(this.ptyController),
      getPtyControllerGeneration: () => this.ptyControllerGeneration,
      listResolvedWorktrees: () => this.listResolvedWorktrees(),
      refreshLocalPtyRecords: (worktrees) =>
        this.refreshPtyWorktreeRecordsWithControllerInventory(
          worktrees,
          null,
          undefined,
          null,
          false,
          {
            includeForegroundProcessEvidence: false,
            refreshForegroundAgents: false,
            supersedesPendingListings: false
          }
        )
    }
  )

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

  refreshAuthoritativeTerminalInventory(): ReturnType<LocalTerminalCensus['refresh']> {
    return this.localTerminalCensus.refresh()
  }

  /** Whether a terminal could live on a known host the local census never asks. */
  knowsNonLocalTerminalHost(): boolean {
    return this.terminalHostScope.knowsHostOutside(new Set([LOCAL_EXECUTION_HOST_ID]))
  }

  hydrateHeadlessMobileSessionTabsFromWorkspaceSession(
    ...rows: Parameters<HeadlessTabHydration['hydrate']>
  ): Set<string> {
    return this.headlessTabHydration.hydrate(...rows)
  }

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
