import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { selectMobileSessionTab } from '../../session-tabs/layout/mobile-session-tab-selection'
import type { OrcaRuntimeWithScheduleMobileSessionTabsChanged as MobileSessionPublication } from '../../session-tabs/publication/session-tabs-change-publication'
import type { OrcaRuntimeWithStoredMobileSnapshotHasStalePreservedTab as MobileSessionPreservation } from '../../session-tabs/restoration/mobile-session-publication-preservation'
import { OrcaRuntimeWithPerformMobileSessionPtyRecordsRefresh } from './perform-mobile-session-pty-records-refresh'
import type { BrowserSessionTabSelectionOptions } from '../../browser/tabs/browser-tab-create-publication'
import type { ServerPagePopupPresentation } from '../../../browser/guest-lifecycle/popups/browser-popup-ownership'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionTerminalTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeNavigationTarget } from '../../../../shared/remote-runtime/session-graph/runtime-navigation'
import { navigationTargetsClients } from '../../../../shared/remote-runtime/session-graph/runtime-navigation'
import {
  activateClientSessionTabSelection,
  deriveClientSessionTabSelection,
  projectClientSessionTabSelection
} from '../../client/navigation/client-session-tab-selection-projection'
import {
  buildHeadlessMobileSessionTabGroups,
  cloneTerminalLayoutSnapshot
} from '../../terminal/surface/mobile-session-layout-projection'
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
    showingTabId?: string,
    /** Receives whether an explicit follow request actually reached a live recipient. */
    followDelivery?: { delivered?: Promise<boolean> }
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
      const delivery = this.emitMobileSessionTabsSnapshotToClient(
        callerSnapshot,
        clientNavigationId,
        callerFollows,
        deliver
      )
      if (callerFollows && followDelivery) {
        followDelivery.delivered = delivery
      }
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
    clientNavigationId: string,
    /** `follow`: the caller asked for this focus itself, so its frame carries a follow intent and a
     *  live renderer moves to the chat's workspace and tab; returns false when no subscriber took it.
     *  Absent, only the stored selection changes, as a host action on its behalf. */
    options: { follow?: boolean } = {}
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
    const followDelivery: { delivered?: Promise<boolean> } = {}
    this.applyMobileSessionTabNavigation(
      snapshot,
      tab.id,
      'caller',
      clientNavigationId,
      options.follow === true,
      undefined,
      followDelivery
    )
    if (options.follow !== true) {
      return true
    }
    return (await followDelivery.delivered) === true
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
    if (snapshot.publicationEpoch.includes(':headless-merge:')) {
      return false
    }
    if (
      this.authoritativeWindowId !== null &&
      this.authoritativeWindowId !== HEADLESS_RUNTIME_WINDOW_ID &&
      this.graphStatus === 'ready'
    ) {
      return false
    }
    return this.shouldMaterializeHeadlessMobileSessionTab(snapshot, tab)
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
    this.persistHeadlessTerminalActiveLeaf(worktreeId, activeTab, nextSnapshot)
    this.emitMobileSessionTabsSnapshot(this.storeMobileSessionSnapshot(worktreeId, nextSnapshot))
  }

  protected persistHeadlessTerminalActiveLeaf(
    worktreeId: string,
    tab: RuntimeMobileSessionTerminalTab,
    snapshot: RuntimeMobileSessionTabsSnapshot
  ): void {
    const session = this.getWorkspaceSessionForWorktree(worktreeId)
    if (!session || !this.store?.setWorkspaceSession) {
      return
    }
    const existingLayout = session.terminalLayoutsByTabId?.[tab.parentTabId]
    const nextLayouts = existingLayout
      ? {
          ...session.terminalLayoutsByTabId,
          [tab.parentTabId]: {
            ...cloneTerminalLayoutSnapshot(existingLayout),
            activeLeafId: tab.leafId
          }
        }
      : session.terminalLayoutsByTabId
    this.setWorkspaceSessionForWorktree(worktreeId, {
      ...session,
      activeTabId: tab.parentTabId,
      activeTabIdByWorktree: {
        ...session.activeTabIdByWorktree,
        [worktreeId]: tab.parentTabId
      },
      ...(session.tabGroups?.[worktreeId]
        ? {
            tabGroups: {
              ...session.tabGroups,
              [worktreeId]: session.tabGroups[worktreeId].map((group) =>
                group.id === snapshot.activeGroupId
                  ? { ...group, activeTabId: tab.parentTabId }
                  : group
              )
            }
          }
        : {}),
      ...(snapshot.activeGroupId
        ? {
            activeGroupIdByWorktree: {
              ...session.activeGroupIdByWorktree,
              [worktreeId]: snapshot.activeGroupId
            }
          }
        : {}),
      terminalLayoutsByTabId: nextLayouts
    })
  }
}
