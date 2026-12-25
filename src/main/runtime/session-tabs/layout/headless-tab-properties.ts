import { HeadlessTerminalActivation } from './headless-terminal-activation'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { ServerPagePopupPresentation } from '../../../browser/guest-lifecycle/popups/browser-popup-ownership'
import { CreatedBrowserTabSelection } from './created-browser-tab-selection'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import {
  renameStructuredSessionTab,
  type SessionTabProps
} from '../chat/structured-session-tab-rename'
import { windowOwns } from '../person/person-workspace-target'
import { resolveMobileSessionHostTabId } from './mobile-session-tab-order'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { SavedHeadlessTabs } from './saved-headless-tabs'
import { HeadlessTabMoves } from './headless-tab-group-moves'
import { HeadlessPaneMoves, livePtyIdOfPane } from './headless-pane-move-to-new-tab'
import { OrcaRuntimeWithCloseHeadlessMobileTerminalTab } from '../terminal-retirement/headless-terminal-tab-close'
import { recordPtySurface } from '../../terminal/surface/pty-recorded-surface-topology'
import { botHomePinRefusal, tabListHomeSessionId } from '../chat/bot-home-snapshot'

export abstract class RuntimeHeadlessTabProperties extends OrcaRuntimeWithCloseHeadlessMobileTerminalTab {
  protected readonly savedHeadlessTabs = new SavedHeadlessTabs({
    getSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
    setWorkspaceSessionForWorktree: (worktreeId, session) =>
      this.setWorkspaceSessionForWorktree(worktreeId, session),
    canSave: () => Boolean(this.store?.setWorkspaceSession)
  })

  protected readonly headlessTerminalActivation = new HeadlessTerminalActivation(
    {
      hasReadyWindow: () =>
        this.authoritativeWindowId !== null &&
        this.authoritativeWindowId !== HEADLESS_RUNTIME_WINDOW_ID &&
        this.graphStatus === 'ready',
      hasAuthoritativeWindow: () => this.hasAuthoritativeWindow(),
      getSnapshots: () => this.mobileSessionTabsByWorktree,
      getSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
      publish: (worktreeId, snapshot) => this.publishSessionTabs(worktreeId, snapshot)
    },
    this.savedHeadlessTabs
  )

  protected readonly headlessTabMoves = new HeadlessTabMoves(
    this.savedHeadlessTabs,
    this.mobileSessionTabOrder,
    {
      publicGroupsOf: (snapshot) => this.toMobileSessionTabsResult(snapshot).tabGroups,
      publish: (worktreeId, snapshot) => this.publishSessionTabs(worktreeId, snapshot)
    }
  )

  private readonly createdBrowserTabSelection = new CreatedBrowserTabSelection({
    getClientPage: (pageId) => getRuntimeBrowserPageRegistry(this).getPage(pageId),
    hasOffscreenBrowser: () => Boolean(this.offscreenBrowserBackend),
    isListedPopup: (pageId) => this.agentBrowserBridge?.isListedServerPopupPage?.(pageId) === true,
    hydrateRows: (...rows) => this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(...rows),
    getRows: (worktreeId) => this.mobileSessionTabsByWorktree.get(worktreeId),
    storeRows: (...rows) => this.storeMobileSessionSnapshot(...rows),
    saveGroups: (...groups) => this.savedHeadlessTabs.setGroups(...groups),
    emit: (rows) => this.emitMobileSessionTabsSnapshot(rows),
    selectForCaller: async (worktreeId, tabId, caller) => {
      this.clientTabNavigation.apply(
        await this.getMobileSessionTabsForWorktree(worktreeId, undefined, {
          includeAgentSenders: false
        }),
        tabId,
        caller.navigation,
        caller.clientNavigationId,
        caller.follows,
        caller.showingTabId
      )
    }
  })

  readonly headlessPaneMoves = new HeadlessPaneMoves(this.savedHeadlessTabs, {
    explicitWorktreeId: (selector) => this.getExplicitSessionWorktreeIdSelector(selector),
    resolveWorktreeId: async (selector) => (await this.resolveWorkspaceSelector(selector)).id,
    hasAuthoritativeWindow: () => this.hasAuthoritativeWindow(),
    hydrateTabs: (worktreeId, options) =>
      this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, options),
    getSnapshot: (worktreeId) => this.mobileSessionTabsByWorktree.get(worktreeId),
    storeSnapshot: (worktreeId, snapshot) => this.storeMobileSessionSnapshot(worktreeId, snapshot),
    notifyTabsChanged: (worktreeId) => this.notifyMobileSessionTabsChanged(worktreeId),
    livePtyIdOfPane: (paneKey) =>
      livePtyIdOfPane(this.ptysById, (pty) => this.paneOfPty(pty).paneKey, paneKey),
    recordPtySurface: (ptyId) => {
      const pty = this.ptysById.get(ptyId)
      if (pty) {
        recordPtySurface(this.terminalIdentity, pty)
      }
    }
  })

  // Remote tab color/pin need persistence and live publication or the next snapshot reverts them.
  async setMobileSessionTabProps(
    worktreeSelector: string,
    args: SessionTabProps
  ): Promise<{ updated: true }> {
    const explicitWorktreeId = this.getExplicitSessionWorktreeIdSelector(worktreeSelector)
    const worktreeId =
      explicitWorktreeId ?? (await this.resolveWorkspaceSelector(worktreeSelector)).id
    this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId)
    // Attached renderers own and republish props; headless writes would be overwritten.
    const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    const hostTabId = snapshot
      ? (resolveMobileSessionHostTabId(snapshot, args.tabId) ?? args.tabId)
      : args.tabId
    // Every client, CLI and older Orca reaches this; Home stays pinned and side chats never pin.
    const pinRefusal = botHomePinRefusal(
      snapshot,
      tabListHomeSessionId(this.store, worktreeId),
      hostTabId,
      args.isPinned
    )
    if (pinRefusal) {
      throw Object.assign(new Error(pinRefusal), { code: 'capability_unsupported' })
    }
    if (
      await this.mainLayoutRenames.setTabProps(worktreeId, hostTabId, {
        color: args.color,
        isPinned: args.isPinned,
        viewMode: args.viewMode,
        customTitle: args.customTitle
      })
    ) {
      return { updated: true }
    }
    const authoritativeWindow = windowOwns(worktreeId) && this.hasAuthoritativeWindow()
    if (
      authoritativeWindow &&
      (args.color !== undefined || args.isPinned !== undefined || args.viewMode !== undefined)
    ) {
      throw Object.assign(
        new Error(
          'Tab color, pin, and view mode edits are unavailable while a desktop window owns the layout'
        ),
        { code: 'capability_unsupported' }
      )
    }
    args = await renameStructuredSessionTab(snapshot, hostTabId, args, () =>
      this.ensureStructuredAgentSessionHost()
    )
    // Sleeping/starting panes lack handles, so title edits must address the tab (#29975).
    const customTitle =
      args.customTitle === undefined ? undefined : args.customTitle?.trim() || null
    if (authoritativeWindow) {
      if (customTitle !== undefined) {
        this.notifier?.renameTerminal(hostTabId, customTitle, worktreeId)
      }
      return { updated: true }
    }
    this.persistHeadlessSessionTabProps(worktreeId, hostTabId, args)
    // Why: a live pane's own title outranks the snapshot's, so name it the way terminal.rename does.
    const liveHandles =
      customTitle === undefined
        ? []
        : this.getPtyIdsForExplicitTabClose(worktreeId, hostTabId).flatMap((ptyId) => {
            const handle = this.handleByPtyId.get(ptyId)
            return handle ? [handle] : []
          })
    for (const handle of liveHandles) {
      await this.renameTerminal(handle, customTitle ?? null)
    }
    if (customTitle !== undefined && liveHandles.length === 0) {
      this.savedHeadlessTabs.setTitle(worktreeId, hostTabId, customTitle)
    }
    // A live pane's rename above already set its title; only a paneless tab needs `title` here.
    this.publishedHeadlessTabs.setProps(worktreeId, hostTabId, {
      ...args,
      ...(customTitle !== undefined && liveHandles.length === 0
        ? {
            customTitle,
            title:
              customTitle ?? this.savedHeadlessTabs.titleWithoutCustomName(worktreeId, hostTabId)
          }
        : {})
    })
    return { updated: true }
  }

  private persistHeadlessSessionTabProps(
    worktreeId: string,
    tabId: string,
    props: { color?: string | null; isPinned?: boolean; viewMode?: 'terminal' | 'chat' }
  ): void {
    const session = this.getWorkspaceSessionForWorktree(worktreeId)
    if (!session || !this.store?.setWorkspaceSession) {
      return
    }
    const tabs = session.tabsByWorktree[worktreeId]
    const nextSession: WorkspaceSessionState = { ...session }
    let changed = false
    if (tabs?.some((tab) => tab.id === tabId)) {
      changed = true
      nextSession.tabsByWorktree = {
        ...session.tabsByWorktree,
        [worktreeId]: tabs.map((tab) =>
          tab.id === tabId
            ? {
                ...tab,
                ...(props.color !== undefined ? { color: props.color } : {}),
                ...(props.isPinned !== undefined ? { isPinned: props.isPinned } : {}),
                ...(props.viewMode !== undefined ? { viewMode: props.viewMode } : {})
              }
            : tab
        )
      }
    }

    const unifiedTabs = session.unifiedTabs?.[worktreeId]
    // A browser row is named by its page; a window keys the tab's props by the saved tab.
    const unifiedId = this.serveBrowserTabs.unifiedTabId(worktreeId, tabId)
    if (unifiedTabs?.some((tab) => tab.id === unifiedId || tab.entityId === unifiedId)) {
      changed = true
      nextSession.unifiedTabs = {
        ...session.unifiedTabs,
        [worktreeId]: unifiedTabs.map((tab) =>
          tab.id === unifiedId || tab.entityId === unifiedId
            ? {
                ...tab,
                ...(props.color !== undefined ? { color: props.color } : {}),
                ...(props.isPinned !== undefined ? { isPinned: props.isPinned } : {})
              }
            : tab
        )
      }
    }

    if (!changed) {
      return
    }
    this.setWorkspaceSessionForWorktree(worktreeId, nextSession)
  }

  protected markHeadlessBrowserSessionTabActive(
    ...page: Parameters<CreatedBrowserTabSelection['select']>
  ): Promise<void> {
    return this.createdBrowserTabSelection.select(...page)
  }

  /** Moves only the paired client whose click opened a server page's popup, as with a link it opens. */
  async showServerPagePopupToClient(popup: ServerPagePopupPresentation): Promise<void> {
    await this.createdBrowserTabSelection.select(popup.worktreeId, popup.browserPageId, {
      focusesHost: false,
      caller: { clientNavigationId: popup.pairedDeviceId, navigation: 'caller', follows: true }
    })
  }
}
