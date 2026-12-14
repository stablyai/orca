import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  resolveMobileSessionActiveTab,
  selectMobileSessionTab
} from '../../session-tabs/layout/mobile-session-tab-selection'
import {
  withSavedActiveSessionTab,
  withSavedActiveTerminalPane
} from '../../session-tabs/layout/saved-active-session-tab'
import type { OrcaRuntimeWithScheduleMobileSessionTabsChanged as MobileSessionPublication } from '../../session-tabs/publication/session-tabs-change-publication'
import type { OrcaRuntimeWithStoredMobileSnapshotHasStalePreservedTab as MobileSessionPreservation } from '../../session-tabs/restoration/mobile-session-publication-preservation'
import { OrcaRuntimeWithPerformMobileSessionPtyRecordsRefresh } from './perform-mobile-session-pty-records-refresh'
import type { BrowserSessionTabSelectionOptions } from '../../browser/tabs/browser-tab-create-publication'
import type { ServerPagePopupPresentation } from '../../../browser/guest-lifecycle/popups/browser-popup-ownership'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  RuntimeMobileSessionSnapshotTab,
  RuntimeMobileSessionTerminalTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeNavigationTarget } from '../../../../shared/remote-runtime/session-graph/runtime-navigation'
import { navigationTargetsClients } from '../../../../shared/remote-runtime/session-graph/runtime-navigation'
import {
  activateClientSessionTabSelection,
  deriveClientSessionTabSelection,
  projectClientSessionTabSelection
} from '../../client/navigation/client-session-tab-selection-projection'
import { windowOwns } from '../../session-tabs/person/person-workspace-target'
import { buildHeadlessMobileSessionTabGroups } from '../../terminal/surface/mobile-session-layout-projection'
import { resolveLocalStructuredSessionSnapshotKey } from '../../session-tabs/restoration/mobile-session-structured-alias-merge'

export abstract class OrcaRuntimeWithApplyMobileSessionTabNavigation extends OrcaRuntimeWithPerformMobileSessionPtyRecordsRefresh {
  protected abstract createMobileSessionTabsDelivery(
    ...args: Parameters<MobileSessionPublication['createMobileSessionTabsDelivery']>
  ): ReturnType<MobileSessionPublication['createMobileSessionTabsDelivery']>

  protected abstract emitMobileSessionTabsSnapshotToClient(
    ...args: Parameters<MobileSessionPublication['emitMobileSessionTabsSnapshotToClient']>
  ): ReturnType<MobileSessionPublication['emitMobileSessionTabsSnapshotToClient']>
  protected abstract isHeadlessMobileSessionPublication(
    ...args: Parameters<MobileSessionPreservation['isHeadlessMobileSessionPublication']>
  ): ReturnType<MobileSessionPreservation['isHeadlessMobileSessionPublication']>

  protected abstract markHeadlessBrowserSessionTabActive(
    worktreeId: string | undefined,
    browserPageId: string,
    options: BrowserSessionTabSelectionOptions
  ): Promise<void>

  /** Moves only the paired client whose click opened a server page's popup, as with a link it opens. */
  async showServerPagePopupToClient(popup: ServerPagePopupPresentation): Promise<void> {
    await this.markHeadlessBrowserSessionTabActive(popup.worktreeId, popup.browserPageId, {
      focusesHost: false,
      caller: { clientNavigationId: popup.pairedDeviceId, navigation: 'caller', follows: true }
    })
  }

  protected applyMobileSessionTabNavigation(
    snapshot: RuntimeMobileSessionTabsResult,
    activeTabId: string,
    navigation: RuntimeNavigationTarget,
    clientNavigationId?: string,
    /** The caller asked for nothing itself (a host action on its behalf), so it must be told to follow. */
    callerFollows = false,
    /** Only listeners now showing this top-level tab follow; the caller always does. */
    showingTabId?: string
  ): RuntimeMobileSessionTabsResult {
    // The caller's own list (the host's without a caller): only its clients follow this activation.
    const list = this.sessionTabListOf(clientNavigationId, snapshot.worktree)
    const deliver = this.createMobileSessionTabsDelivery(list)
    let callerSnapshot: RuntimeMobileSessionTabsResult | null = null
    if (navigationTargetsClients(navigation)) {
      // Follow is live intent; reconnecting devices must not inherit stale navigation.
      // Showing a tab means looking at this workspace now, not having last left it there.
      const listeners =
        showingTabId === undefined
          ? [...this.mobileSessionTabListeners]
          : this.selectMobileSessionTabsListeners(snapshot.worktree)
      const ids = new Set(
        listeners
          .map((subscription) => subscription.clientNavigationId)
          .filter(
            (id): id is string =>
              Boolean(id) && this.sessionTabListOf(id, snapshot.worktree) === list
          )
          .filter(
            (id) =>
              showingTabId === undefined ||
              this.clientSessionTabSelections.shownTopLevelTabId(snapshot, id) === showingTabId
          )
      )
      if (clientNavigationId) {
        ids.add(clientNavigationId)
      }
      for (const id of ids) {
        const projected = this.clientSessionTabSelections.activate(
          this.withSessionTabsHolds(snapshot, id),
          id,
          activeTabId
        )
        this.emitMobileSessionTabsSnapshotToClient(projected, id, true, deliver)
        if (id === clientNavigationId) {
          callerSnapshot = projected
        }
      }
    } else if (clientNavigationId) {
      // Follow-host adds the host as a target without replacing caller navigation.
      callerSnapshot = this.clientSessionTabSelections.activate(
        this.withSessionTabsHolds(snapshot, clientNavigationId),
        clientNavigationId,
        activeTabId
      )
      this.emitMobileSessionTabsSnapshotToClient(
        callerSnapshot,
        clientNavigationId,
        callerFollows,
        deliver
      )
    }
    if (clientNavigationId) {
      return callerSnapshot ?? this.projectMobileSessionTabsForClient(snapshot, clientNavigationId)
    }
    if (navigation === 'caller') {
      const selection = activateClientSessionTabSelection(
        snapshot,
        deriveClientSessionTabSelection(snapshot),
        activeTabId
      )
      return projectClientSessionTabSelection(snapshot, selection).snapshot
    }
    return snapshot
  }

  /** Select a newly created tab for one client; false if absent. Unlike a tap, this never wakes or respawns a pending pane. */
  async selectCreatedMobileSessionTabForClient(
    worktreeId: string,
    surface: { tabId: string; leafId: string } | { sessionId: string },
    clientNavigationId: string
  ): Promise<boolean> {
    const resolvedWorktreeId =
      'sessionId' in surface
        ? resolveLocalStructuredSessionSnapshotKey(
            this.mobileSessionTabsByWorktree,
            (id) => this.workspaceSessions.tryGetHostId(id),
            worktreeId
          )
        : worktreeId
    const snapshot = await this.sessionTabListOfClient(resolvedWorktreeId, clientNavigationId)
    const tab = snapshot.tabs.find((candidate) =>
      'sessionId' in surface
        ? candidate.type === 'agent-session' && candidate.sessionId === surface.sessionId
        : candidate.type === 'terminal' &&
          candidate.parentTabId === surface.tabId &&
          candidate.leafId === surface.leafId
    )
    if (!tab) {
      return false
    }
    this.applyMobileSessionTabNavigation(snapshot, tab.id, 'caller', clientNavigationId)
    return true
  }

  /** Of the host's list: a teammate's own list reopens its tabs where they open. */
  reopenClosedMobileSessionTab(worktreeId: string, tabId: string): void {
    this.clientSessionTabSelections.reopenForAllClients(worktreeId, tabId)
  }

  async reopenMobileSessionTabForClient(
    worktreeId: string,
    sessionId: string,
    clientNavigationId: string
  ): Promise<boolean> {
    const resolvedWorktreeId = resolveLocalStructuredSessionSnapshotKey(
      this.mobileSessionTabsByWorktree,
      (id) => this.workspaceSessions.tryGetHostId(id),
      worktreeId
    )
    const snapshot = await this.sessionTabListOfClient(resolvedWorktreeId, clientNavigationId)
    const tab = snapshot.tabs.find(
      (candidate) => candidate.type === 'agent-session' && candidate.sessionId === sessionId
    )
    if (!tab) {
      return false
    }
    const projected = this.clientSessionTabSelections.reopen(
      this.withSessionTabsHolds(snapshot, clientNavigationId),
      clientNavigationId,
      tab.id
    )
    if (!projected.tabs.some((candidate) => candidate.id === tab.id)) {
      return false
    }
    this.emitMobileSessionTabsSnapshotToClient(projected, clientNavigationId)
    return true
  }

  protected shouldMaterializeHeadlessMobileSessionTab(
    snapshot: RuntimeMobileSessionTabsSnapshot,
    tab: RuntimeMobileSessionTerminalTab
  ): boolean {
    return (
      this.isHeadlessMobileSessionPublication(snapshot.publicationEpoch) ||
      this.hasServeOrSshOwnedBinding(tab)
    )
  }

  protected shouldPersistHeadlessMobileSessionActivation(
    snapshot: RuntimeMobileSessionTabsSnapshot,
    tab: RuntimeMobileSessionTerminalTab
  ): boolean {
    return (
      !this.windowOwnsMobileSessionSelection(snapshot) &&
      this.shouldMaterializeHeadlessMobileSessionTab(snapshot, tab)
    )
  }

  private windowOwnsMobileSessionSelection(snapshot: RuntimeMobileSessionTabsSnapshot): boolean {
    return (
      snapshot.publicationEpoch.includes(':headless-merge:') ||
      (this.authoritativeWindowId !== null &&
        this.authoritativeWindowId !== HEADLESS_RUNTIME_WINDOW_ID &&
        this.graphStatus === 'ready')
    )
  }

  private readonly latestHostTabPicks = new Map<string, symbol>()

  /** Claims the host's pick before any wait; the returned save of a chat, editor or browser tab is
   *  dropped if a later request or change moved the host meanwhile. */
  protected claimHostTabPick(worktreeId: string): (tabId: string) => void {
    const pick = Symbol()
    this.latestHostTabPicks.set(worktreeId, pick)
    const shownBefore = this.mobileSessionTabsByWorktree.get(worktreeId)?.activeTabId
    return (tabId) => {
      const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
      const tab = snapshot?.tabs.find((candidate) => candidate.id === tabId)
      if (
        !snapshot ||
        !tab ||
        this.latestHostTabPicks.get(worktreeId) !== pick ||
        (snapshot.activeTabId !== shownBefore && snapshot.activeTabId !== tabId) ||
        this.windowOwnsMobileSessionSelection(snapshot)
      ) {
        return
      }
      const next = selectMobileSessionTab(
        { ...snapshot, snapshotVersion: snapshot.snapshotVersion + 1 },
        tab
      )
      this.persistHeadlessActiveSessionTab(worktreeId, tab, next)
      this.emitMobileSessionTabsSnapshot(this.storeMobileSessionSnapshot(worktreeId, next))
    }
  }

  protected activateHeadlessMobileSessionTerminalTab(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot,
    activeTab: RuntimeMobileSessionTerminalTab
  ): void {
    const tabs = snapshot.tabs.map((candidate) => ({
      ...candidate,
      isActive: candidate.id === activeTab.id
    }))
    const tabGroups = buildHeadlessMobileSessionTabGroups(
      worktreeId,
      tabs,
      activeTab,
      snapshot.tabGroups
    )
    const nextSnapshot = selectMobileSessionTab(
      {
        ...snapshot,
        activeGroupId:
          tabGroups.find((group) => group.tabOrder.includes(activeTab.parentTabId))?.id ??
          snapshot.activeGroupId,
        publicationEpoch: `headless:${Date.now().toString(36)}`,
        snapshotVersion: snapshot.snapshotVersion + 1,
        activeTabId: activeTab.id,
        activeTabType: 'terminal',
        tabGroups,
        tabs
      },
      activeTab
    )
    this.persistHeadlessActiveSessionTab(worktreeId, activeTab, nextSnapshot)
    this.emitMobileSessionTabsSnapshot(this.storeMobileSessionSnapshot(worktreeId, nextSnapshot))
  }

  protected persistHeadlessActiveSessionTab(
    worktreeId: string,
    tab: RuntimeMobileSessionSnapshotTab,
    snapshot: RuntimeMobileSessionTabsSnapshot
  ): void {
    const session = this.getWorkspaceSessionForWorktree(worktreeId)
    if (!session || !this.store?.setWorkspaceSession) {
      return
    }
    this.setWorkspaceSessionForWorktree(
      worktreeId,
      tab.type === 'terminal'
        ? withSavedActiveTerminalPane(session, worktreeId, tab, snapshot.activeGroupId)
        : withSavedActiveSessionTab(session, worktreeId, tab)
    )
  }

  /** Main's layout close leaves a headless group with no pick; save the one clients were handed. */
  protected async persistHeadlessCloseSuccessors(
    queued: Promise<void>,
    worktreeIds: readonly string[]
  ): Promise<void> {
    await queued
    for (const worktreeId of worktreeIds) {
      const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
      const successor = snapshot && resolveMobileSessionActiveTab(snapshot, snapshot.tabs)
      const session = this.getWorkspaceSessionForWorktree(worktreeId)
      const group = session?.tabGroups?.[worktreeId]?.find(
        (candidate) => candidate.id === snapshot?.activeGroupId
      )
      const windowSaves = windowOwns(worktreeId) && this.hasAuthoritativeWindow()
      if (!windowSaves && successor && group?.activeTabId === null) {
        this.persistHeadlessActiveSessionTab(worktreeId, successor, snapshot)
      }
    }
  }
}
