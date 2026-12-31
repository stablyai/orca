import { MobileBrowserTabClose } from '../session-lifecycle/close/mobile-browser-tab-close'
import { SavedBrowserTabClose } from '../session-lifecycle/close/saved-browser-tab-close'
import { buildRuntimeClientBrowserTabs } from '../session-lifecycle/projection/build-runtime-client-browser-tabs'
import { HeadlessBrowserTabRows } from '../session-lifecycle/projection/headless-browser-tab-rows'
import { HeadlessBrowserTabReconciliation } from '../session-lifecycle/projection/reconcile-headless-mobile-session-browser-tabs'
import { BrowserRowRetirement } from '../session-tabs/layout/browser-row-retirement'
import { MobileBrowserTabOwnership } from '../session-tabs/restoration/mobile-browser-tab-ownership'
import { ClientHostedBrowserPageSaves } from './client-pages/client-hosted-browser-page-saves'
import { ClientHostedBrowserRowPublisher } from './client-pages/client-hosted-browser-row-publication'
import { getRuntimeBrowserPageRegistry } from './client-pages/runtime-browser-page-registry'
import { tryCloseRuntimeBrowserEngineTab } from './installation/runtime-browser-commands-factory'
import type { RuntimeBrowser, RuntimeBrowserDeps } from './runtime-browser-contract'

/** What the rows ask of the part that owns them. */
type BrowserRowOwner = Pick<
  RuntimeBrowser,
  | 'browserHostBindings'
  | 'browserTabClose'
  | 'cancelBrowserMetadataChanges'
  | 'hostLeases'
  | 'serveBrowserTabs'
> & {
  getRowBridge(): RuntimeBrowser['agentBrowserBridge']
  /** A page changed in this list and its rows do not show that yet. */
  hasPendingMetadata(list: string): boolean
}

type BrowserRowControls = {
  mobileBrowserTabs: MobileBrowserTabOwnership
  headlessBrowserTabRows: HeadlessBrowserTabRows
  headlessBrowserTabs: HeadlessBrowserTabReconciliation
  clientHostedBrowserRows: ClientHostedBrowserRowPublisher
  clientBrowserPageSaves: ClientHostedBrowserPageSaves
  browserRowRetirement: BrowserRowRetirement
  savedBrowserTabClose: SavedBrowserTabClose
  mobileBrowserTabClose: MobileBrowserTabClose
}

/** Wires a page's rows: who owns them, how they are listed, saved, closed and dropped. */
export function createBrowserRowControls(
  deps: RuntimeBrowserDeps,
  owner: BrowserRowOwner
): BrowserRowControls {
  const { window, host, sessions, tabs } = deps
  const { browserHostBindings, serveBrowserTabs } = owner
  const mobileBrowserTabs = new MobileBrowserTabOwnership({
    getSnapshot: (worktreeId) => tabs().mobileSessionTabsByWorktree.get(worktreeId),
    getAcceptedRendererSnapshot: (worktreeId) => tabs().acceptedWindowSnapshots.get(worktreeId),
    hasAuthoritativeWindow: () => window.hasAuthoritativeWindow()
  })
  const headlessBrowserTabRows = createHeadlessRows(deps, owner, mobileBrowserTabs)
  const headlessBrowserTabs = new HeadlessBrowserTabReconciliation(headlessBrowserTabRows, {
    hasOffscreenBackend: () => Boolean(browserHostBindings.offscreenBackend),
    hasAuthoritativeWindow: () => window.hasAuthoritativeWindow(),
    getAcceptedRendererIdentityKeys: (snapshot) =>
      mobileBrowserTabs.acceptedRendererTabKeys(snapshot),
    isRendererOwnedTab: (snapshot, tab) => mobileBrowserTabs.isRendererOwned(snapshot, tab),
    storeSnapshot: (worktreeId, snapshot) => tabs().storeMobileSessionSnapshot(worktreeId, snapshot)
  })
  const clientHostedBrowserRows = createClientHostedRows(deps, owner)
  const clientBrowserPageSaves = new ClientHostedBrowserPageSaves({
    getStore: () => host.store,
    getRegistry: () => getRuntimeBrowserPageRegistry(host.key),
    getWorkspaceSession: (list) => sessions.getWorkspaceSessionForWorktree(list),
    setWorkspaceSession: (list, session) => sessions.setWorkspaceSessionForWorktree(list, session)
  })
  const browserRowRetirement = new BrowserRowRetirement({
    closeSaved: (...page) => serveBrowserTabs.closed(...page),
    republishClientRows: (worktreeId) => {
      clientHostedBrowserRows.publish(worktreeId)
      clientBrowserPageSaves.save(worktreeId)
    },
    getRows: (worktreeId) => tabs().mobileSessionTabsByWorktree.get(worktreeId),
    publish: (worktreeId, rows) => {
      let stored = tabs().storeMobileSessionSnapshot(worktreeId, rows)
      if (owner.hasPendingMetadata(worktreeId)) {
        headlessBrowserTabs.reconcile(worktreeId, stored)
        stored = tabs().mobileSessionTabsByWorktree.get(worktreeId) ?? stored
        owner.cancelBrowserMetadataChanges(worktreeId)
        tabs().sessionTabsPublication.cancelScheduled(worktreeId)
      }
      tabs().emitMobileSessionTabsSnapshot(stored)
    }
  })
  const savedBrowserTabClose = new SavedBrowserTabClose({
    hasOffscreenBrowser: () => Boolean(browserHostBindings.offscreenBackend),
    getSession: (worktreeId) => sessions.getWorkspaceSessionForWorktree(worktreeId),
    applyLayoutCommand: (command) => deps.layout().applyLayoutCommand(command),
    getServeTabs: () => serveBrowserTabs,
    retireRow: (...row) => browserRowRetirement.retire(...row)
  })
  const mobileBrowserTabClose = new MobileBrowserTabClose(
    {
      getClientPage: (pageId) => getRuntimeBrowserPageRegistry(host.key).getPage(pageId),
      closeEngineTab: (...tab) =>
        tryCloseRuntimeBrowserEngineTab(
          {
            browserTabClose: (params) => owner.browserTabClose(params),
            retireRuntimeOwnedBrowserSessionTab: (...row) => browserRowRetirement.retire(...row)
          },
          ...tab
        ),
      getAgentBridge: owner.getRowBridge,
      getOffscreenBrowser: () => browserHostBindings.offscreenBackend,
      isHeadlessOwned: (...tab) => mobileBrowserTabs.isHeadlessOwned(...tab),
      getNotifier: () => window.notifier,
      getSession: (worktreeId) => sessions.getWorkspaceSessionForWorktree(worktreeId),
      applyLayoutCommand: (command) => deps.layout().applyLayoutCommand(command),
      retireRow: (...row) => browserRowRetirement.retire(...row)
    },
    savedBrowserTabClose
  )
  return {
    mobileBrowserTabs,
    headlessBrowserTabRows,
    headlessBrowserTabs,
    clientHostedBrowserRows,
    clientBrowserPageSaves,
    browserRowRetirement,
    savedBrowserTabClose,
    mobileBrowserTabClose
  }
}

function createHeadlessRows(
  { window, host, sessions }: RuntimeBrowserDeps,
  { browserHostBindings, hostLeases, serveBrowserTabs, getRowBridge }: BrowserRowOwner,
  mobileBrowserTabs: MobileBrowserTabOwnership
): HeadlessBrowserTabRows {
  return new HeadlessBrowserTabRows({
    getOffscreenBackend: () => browserHostBindings.offscreenBackend,
    getAgentBridge: getRowBridge,
    hasAuthoritativeWindow: () => window.hasAuthoritativeWindow(),
    getRendererOwnedPageIds: (worktreeId) => mobileBrowserTabs.rendererOwnedPageIds(worktreeId),
    listUnstartedServeTabs: (worktreeId) => serveBrowserTabs.listUnstarted(worktreeId),
    listClientHostedTabs: (worktreeId) =>
      buildRuntimeClientBrowserTabs(
        getRuntimeBrowserPageRegistry(host.key).pagesOf(worktreeId),
        hostLeases
      ),
    getWorkspaceSession: (worktreeId) => sessions.getWorkspaceSessionForWorktree(worktreeId)
  })
}

function createClientHostedRows(
  { window, host }: RuntimeBrowserDeps,
  { hostLeases }: BrowserRowOwner
): ClientHostedBrowserRowPublisher {
  return new ClientHostedBrowserRowPublisher({
    listClientPages: (worktreeId) => getRuntimeBrowserPageRegistry(host.key).pagesOf(worktreeId),
    getClientPage: (browserPageId) =>
      getRuntimeBrowserPageRegistry(host.key).getPage(browserPageId),
    hasLivePlacement: (browserPageId) => hostLeases.getPlacement(browserPageId) !== undefined,
    resolveDeviceName: (pairedDeviceId) => host.pairedDeviceName(pairedDeviceId),
    isOwnerDevice: (pairedDeviceId) => host.botShareDevices?.isOwnerDevice(pairedDeviceId) ?? false,
    getEmitter: () => {
      const { notifier } = window
      return notifier ? (event) => notifier.clientHostedBrowserRowsChanged(event) : null
    }
  })
}
