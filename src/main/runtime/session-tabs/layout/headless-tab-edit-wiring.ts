import { HEADLESS_RUNTIME_WINDOW_ID } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import type { ClientTabNavigation } from '../../client/navigation/client-tab-navigation'
import { recordPtySurface } from '../../terminal/surface/pty-recorded-surface-topology'
import type { SessionTabEditsDeps } from '../session-tab-edits-contract'
import { CreatedBrowserTabSelection } from './created-browser-tab-selection'
import { HeadlessPaneMoves, livePtyIdOfPane } from './headless-pane-move-to-new-tab'
import { HeadlessTabMoves } from './headless-tab-group-moves'
import { HeadlessTerminalActivation } from './headless-terminal-activation'
import { RuntimeMobileSessionTabOrder } from './mobile-session-tab-order'

/** Edits of tabs no window shows, which main saves and publishes itself. */
export function createHeadlessTabEdits(
  deps: Pick<SessionTabEditsDeps, 'window' | 'host' | 'records' | 'catalog' | 'browser' | 'tabs'>,
  clientNavigation: ClientTabNavigation
) {
  const { window, host, records, catalog, browser, tabs } = deps
  const { savedHeadlessTabs } = tabs

  const headlessTerminalActivation = new HeadlessTerminalActivation(
    {
      hasReadyWindow: () =>
        window.authoritativeWindowId !== null &&
        window.authoritativeWindowId !== HEADLESS_RUNTIME_WINDOW_ID &&
        window.graphStatus === 'ready',
      publish: (worktreeId, snapshot) => tabs.publishSessionTabs(worktreeId, snapshot)
    },
    savedHeadlessTabs
  )

  const tabOrder = new RuntimeMobileSessionTabOrder({
    isRendererOwnedMobileBrowserTab: (snapshot, tab) =>
      browser.mobileBrowserTabs.isRendererOwned(snapshot, tab),
    getListedBrowserTabsByPageId: (worktreeId) => tabs.getListedBrowserTabsByPageId(worktreeId)
  })
  const headlessTabMoves = new HeadlessTabMoves(savedHeadlessTabs, tabOrder, {
    publicGroupsOf: (snapshot) => tabs.toMobileSessionTabsResult(snapshot).tabGroups,
    publish: (worktreeId, snapshot) => tabs.publishSessionTabs(worktreeId, snapshot),
    shouldEqualizeSplits: () => host.store?.getSettings().terminalEqualizeSplits !== false
  })

  const headlessPaneMoves = new HeadlessPaneMoves(savedHeadlessTabs, {
    explicitWorktreeId: (selector) => catalog.getExplicitSessionWorktreeIdSelector(selector),
    resolveWorktreeId: async (selector) => (await catalog.resolveWorkspaceSelector(selector)).id,
    hasAuthoritativeWindow: () => window.hasAuthoritativeWindow(),
    hydrateTabs: (worktreeId, options) =>
      tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, options),
    getSnapshot: (worktreeId) => tabs.mobileSessionTabsByWorktree.get(worktreeId),
    storeSnapshot: (worktreeId, snapshot) => tabs.storeMobileSessionSnapshot(worktreeId, snapshot),
    notifyTabsChanged: (worktreeId) => tabs.notifyMobileSessionTabsChanged(worktreeId),
    livePtyIdOfPane: (paneKey) =>
      livePtyIdOfPane(records.ptysById, (pty) => records.paneOfPty(pty).paneKey, paneKey),
    recordPtySurface: (ptyId) => {
      const pty = records.ptysById.get(ptyId)
      if (pty) {
        recordPtySurface(records.terminalIdentity, pty)
      }
    }
  })

  const createdBrowserTabSelection = new CreatedBrowserTabSelection({
    getClientPage: (pageId) => getRuntimeBrowserPageRegistry(host.key).getPage(pageId),
    hasOffscreenBrowser: () => Boolean(browser.offscreenBrowserBackend),
    isListedPopup: (pageId) =>
      browser.agentBrowserBridge?.isListedServerPopupPage?.(pageId) === true,
    hydrateRows: (...rows) => tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(...rows),
    getRows: (worktreeId) => tabs.mobileSessionTabsByWorktree.get(worktreeId),
    storeRows: (...rows) => tabs.storeMobileSessionSnapshot(...rows),
    saveGroups: (...groups) => savedHeadlessTabs.setGroups(...groups),
    emit: (rows) => tabs.emitMobileSessionTabsSnapshot(rows),
    selectForCaller: async (worktreeId, tabId, caller) => {
      clientNavigation.apply(
        await tabs.getMobileSessionTabsForWorktree(worktreeId, undefined, {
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

  return {
    headlessTerminalActivation,
    tabOrder,
    headlessTabMoves,
    headlessPaneMoves,
    createdBrowserTabSelection
  }
}
