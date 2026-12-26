import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import { hasRuntimeBrowserEngineSessionTab } from '../../browser/installation/runtime-browser-commands-factory'
import { TabTerminals } from '../../terminal/focus/tab-terminals'
import { TerminalSplitSources } from '../../terminal/launch/terminal-split-sources'
import { MobileTerminalSurfaces } from '../../terminal/view/mobile-terminal-surfaces'
import { PtyBackedSessionPublication } from '../publication/pty-backed-session-publication'
import type {
  SessionTabLists,
  SessionTabListsDeps
} from '../publication/session-tab-lists-contract'
import { HeadlessTabHydration } from './headless-tab-hydration'
import { HeadlessMobileTabPreservation } from './mobile-session-preservation'
import { PairedRendererTerminals } from './paired-renderer-terminals'
import { RendererRetiredTerminalTabs } from './renderer-retired-terminal-tabs'
import { RendererTerminalRescue } from './renderer-session-terminal-rescue'
import { SessionPtyRecordsRefresh } from './session-pty-records-refresh'

/** Ties the rows of a tab list to the terminals main runs behind them. */
export function createListedTerminals(
  deps: Pick<SessionTabListsDeps, 'window' | 'records' | 'ptyHost' | 'sessions'>,
  tabs: SessionTabLists
) {
  const { window, records, ptyHost, sessions } = deps
  const getSnapshot = (worktreeId: string) => tabs.mobileSessionTabsByWorktree.get(worktreeId)
  const pendingCreateOf = (worktreeId: string, tabId: string) =>
    tabs.pendingTerminalCreates.get(`${worktreeId}::${tabId}`)

  const ptyBackedSessionTabs = new PtyBackedSessionPublication({
    isSurfaceAllowed: (...surface) => sessions.sessionSurfaceMembership.isAllowed(...surface),
    getSnapshot,
    getDisplayRecord: (pty) => records.terminalTitles.ptyDisplayRecord(pty),
    getManualTitle: (pty) => records.getPtyManualTitle(pty),
    getWorkspaceSession: (worktreeId) => sessions.getWorkspaceSessionForWorktree(worktreeId),
    storeSnapshot: (worktreeId, snapshot) => tabs.storeMobileSessionSnapshot(worktreeId, snapshot),
    notifyTabsChanged: (worktreeId) => tabs.notifyMobileSessionTabsChanged(worktreeId)
  })

  const terminalSplitSources = new TerminalSplitSources({
    getTab: (tabId) => records.windowTabs.get(tabId),
    getLeaf: (tabId, leafId) => records.leaves.get(records.getLeafKey(tabId, leafId)),
    getPty: (ptyId) => records.ptysById.get(ptyId),
    getWorkspaceSession: (worktreeId) => sessions.getWorkspaceSessionForWorktree(worktreeId),
    getMobileSnapshots: () => tabs.mobileSessionTabsByWorktree
  })

  const pairedRendererTerminals = new PairedRendererTerminals({
    getPty: (ptyId) => records.ptysById.get(ptyId),
    paneOfPty: (pty) => records.paneOfPty(pty),
    getSnapshot,
    storeSnapshot: (worktreeId, snapshot) => tabs.storeMobileSessionSnapshot(worktreeId, snapshot),
    publishTerminal: (worktreeId, pty, options) =>
      ptyBackedSessionTabs.publish(worktreeId, pty, options)
  })

  const rendererTerminalRescue = new RendererTerminalRescue({
    getPtys: () => records.ptysById,
    paneOfPty: (pty) => records.paneOfPty(pty),
    getPendingStartupCommand: (worktreeId, tabId) =>
      pendingCreateOf(worktreeId, tabId)?.startupCommand,
    hasSpawnCommand: (ptyId) => records.spawnCommandOf(ptyId) !== undefined,
    noteSpawnCommand: (ptyId, command) => records.noteTerminalSpawnCommand(ptyId, command),
    getPtyController: () => ptyHost.ptyController
  })

  const mobileTerminalSurfaces = new MobileTerminalSurfaces(
    {
      getSnapshot,
      toTabsResult: (snapshot) => tabs.toMobileSessionTabsResult(snapshot),
      getPendingCreate: pendingCreateOf,
      paneOfPty: (pty) => records.paneOfPty(pty)
    },
    {
      graphSyncCallbacks: window.graphSyncCallbacks,
      rescue: rendererTerminalRescue,
      pairedRendererTerminals,
      sessionTabs: ptyBackedSessionTabs
    }
  )

  const tabTerminals = new TabTerminals({
    getPtys: () => records.ptysById,
    getLeaves: () => records.leaves,
    tabWorkspaceOf: (pty) => records.tabWorkspaceOf(pty),
    captureTerminalPaneReader: () => records.captureTerminalPaneReader()
  })

  return {
    ptyBackedSessionTabs,
    terminalSplitSources,
    pairedRendererTerminals,
    rendererTerminalRescue,
    mobileTerminalSurfaces,
    tabTerminals
  }
}

/** Which tabs only main knows of: saved ones it brings back, live ones a window's report must not drop. */
export function createTabRestoration(
  deps: Pick<
    SessionTabListsDeps,
    'window' | 'host' | 'records' | 'ptyHost' | 'sessions' | 'browser'
  >,
  tabs: SessionTabLists
) {
  const { window, host, records, ptyHost, sessions, browser } = deps
  const pageRegistry = () => getRuntimeBrowserPageRegistry(host.key)
  const isTerminalCreatePending = (worktreeId: string, tabId: string) =>
    tabs.pendingTerminalCreates.has(`${worktreeId}::${tabId}`)
  const hasLiveRuntimeOwnedPty = (worktreeId: string, tab: RuntimeMobileSessionTerminalTab) =>
    sessions.sessionPtyOwnership.hasLiveRuntimeSessionBinding(worktreeId, tab)

  const hydration = new HeadlessTabHydration(
    {
      getStore: () => host.store,
      getSession: (worktreeId) => sessions.getWorkspaceSessionForWorktree(worktreeId),
      hasAuthoritativeWindow: () => window.hasAuthoritativeWindow(),
      runsBrowserPages,
      mainWritesRows: (worktreeId) => tabs.mainWritesSessionRows(worktreeId),
      refreshMainWrittenPages: (worktreeId) => browser.refreshRuntimeBrowserPages(worktreeId),
      getRows: (worktreeId) => tabs.mobileSessionTabsByWorktree.get(worktreeId),
      storeRows: (...rows) => tabs.storeMobileSessionSnapshot(...rows)
    },
    {
      ptyOwnership: sessions.sessionPtyOwnership,
      expiredSshPanes: ptyHost.expiredSshPaneLeases,
      browserTabRows: browser.headlessBrowserTabRows,
      browserTabs: browser.headlessBrowserTabs
    }
  )

  const retiredTerminals = new RendererRetiredTerminalTabs({
    getWorkspaceSession: (worktreeId) => sessions.getWorkspaceSessionForWorktree(worktreeId),
    isTerminalCreatePending,
    hasLiveRuntimeOwnedPty,
    clearRuntimeOwnership: (worktreeId, snapshot, parentTabId) =>
      sessions.sessionPtyOwnership.releaseTab(worktreeId, snapshot, parentTabId),
    getPty: (ptyId) => records.ptysById.get(ptyId),
    paneOf: (pty) => records.paneOfPty(pty),
    setPairedRendererOwnership: (ptyId, owned) =>
      tabs.pairedRendererTerminals.setOwned(ptyId, owned)
  })

  const preservation = new HeadlessMobileTabPreservation(
    browser.mobileBrowserTabs,
    retiredTerminals,
    {
      getClientPage: (browserPageId) => pageRegistry().getPage(browserPageId),
      hasOffscreenBrowserBackend: () => Boolean(browser.offscreenBrowserBackend),
      getBrowserBridge: () => browser.agentBrowserBridge,
      getListedBrowserTabsByPageId: (worktreeId) => tabs.getListedBrowserTabsByPageId(worktreeId),
      isTerminalCreatePending,
      hasLiveRuntimeOwnedPty,
      hasServeOrSshOwnedPty: (worktreeId, tab) =>
        sessions.sessionPtyOwnership.hasLiveOrPersistedServeOrSshBinding(worktreeId, tab)
    }
  )

  function runsBrowserPages(worktreeId?: string): boolean {
    if (
      browser.offscreenBrowserBackend ||
      browser.agentBrowserBridge?.hasListedServerPopupPages?.(worktreeId)
    ) {
      return true
    }
    return (
      Boolean(worktreeId) &&
      (pageRegistry().pagesOf(worktreeId!).length > 0 ||
        hasRuntimeBrowserEngineSessionTab(worktreeId!))
    )
  }

  return { hydration, retiredTerminals, preservation }
}

export function createSessionPtyRecordsRefresh({
  host,
  catalog,
  ptyHost,
  sessions,
  registry
}: Pick<
  SessionTabListsDeps,
  'host' | 'catalog' | 'ptyHost' | 'sessions' | 'registry'
>): SessionPtyRecordsRefresh {
  return new SessionPtyRecordsRefresh({
    getController: () => ptyHost.ptyController,
    peekWorkspaces: () => catalog.resolvedWorktrees.peek(),
    listWorkspaces: () => catalog.listResolvedWorktrees(),
    getFolderWorkspace: (folderWorkspaceId) => {
      const folder = host.store?.getFolderWorkspaces?.().find(({ id }) => id === folderWorkspaceId)
      return folder ? catalog.folderWorkspaceToResolvedWorktree(folder) : null
    },
    buildWorkspace: (worktreeId) => catalog.worktreeCatalog.fromId(worktreeId),
    listKnownWorkspaces: (...known) => catalog.worktreeCatalog.knownForTarget(...known),
    getSessionHostId: (worktreeId) => sessions.findSessionHostId(worktreeId),
    refreshRecords: (workspaces, targetWorktreeId, targetConnectionId) =>
      registry().refreshRecordsWithInventory(
        workspaces,
        targetWorktreeId,
        undefined,
        targetConnectionId,
        false,
        { includeForegroundProcessEvidence: false }
      )
  })
}
