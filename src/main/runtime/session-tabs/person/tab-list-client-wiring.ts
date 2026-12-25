import type { ClientHostedPageReconciliationWindow } from '../../browser/client-pages/client-hosted-page-reconciliation-window'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import { windowStatusReplicaPool } from '../../session-graph/window-status-replica-pool'
import { MobileSessionTabListeners } from '../publication/mobile-session-tab-listeners'
import type {
  SessionTabLists,
  SessionTabListsDeps
} from '../publication/session-tab-lists-contract'
import type { WorkspaceTabFrames } from '../publication/workspace-tab-frames'
import { StatusTabListLookup } from '../restoration/status-tab-list-lookup'
import { CallerTabLists } from './caller-tab-lists'
import { ClientTabListReads } from './client-tab-list-reads'
import { SessionTabListOwners } from './session-tab-list-owners'
import { TeammateWorkspaceFrames } from './teammate-workspace-frame'
import { heldPageOf } from './teammate-workspace-surfaces'

/** Lets the page registry name whose list holds a page (`heldPageOf`). */
export function wirePageHolders({
  host,
  browser
}: Pick<SessionTabListsDeps, 'host' | 'browser'>): void {
  getRuntimeBrowserPageRegistry(host.service).setHolderLookup((pageId) =>
    heldPageOf(browser.heldPageStarts, host.store, pageId)
  )
}

/** Who reads which tab list: the listeners, the devices of each person, and callers in a terminal. */
export function createTabListClients(
  deps: Pick<SessionTabListsDeps, 'window' | 'host' | 'records' | 'catalog' | 'browser' | 'chats'>,
  tabs: SessionTabLists,
  hostedPages: ClientHostedPageReconciliationWindow,
  projectForClient: WorkspaceTabFrames['projectForClient']
) {
  const { window, host, records, catalog, browser, chats } = deps
  const getBots = () => host.store?.getBots?.() ?? []
  const workspaceSelectors = {
    getBots,
    explicitWorktreeId: (selector: string) =>
      catalog.getExplicitSessionWorktreeIdSelector(selector),
    resolveWorkspace: (selector: string) => catalog.resolveWorkspaceSelector(selector)
  }

  const sessionTabListOwners = new SessionTabListOwners({
    getStore: () => host.store,
    getBots,
    getShareDevices: () => host.botShareDevices,
    getSelections: () => tabs.clientSessionTabSelections
  })

  const teammateWorkspaceFrames = new TeammateWorkspaceFrames({
    getStore: () => host.store,
    hydrate: (list) => {
      browser.publishPendingBrowserMetadata(list)
      tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(list)
    },
    getRows: (list) => tabs.mobileSessionTabsByWorktree.get(list),
    storeRows: (list, rows) => tabs.storeMobileSessionSnapshot(list, rows),
    emptyResult: (...empty) => tabs.agentSenderFrames.emptyFrame(...empty),
    toResult: (rows) => tabs.toMobileSessionTabsResult(rows),
    withSenders: (frame) => tabs.agentSenderFrames.withSenders(frame),
    projectForClient
  })

  const mobileSessionTabListeners = new MobileSessionTabListeners({
    reconciliation: hostedPages,
    graph: window.graphAuthority,
    statusReplicas: () => windowStatusReplicaPool(host.service),
    flushPendingChanges: () => tabs.sessionTabsPublication.flushAllScheduled(),
    listNameOf: (...client) => sessionTabListOwners.listNameOf(...client),
    listenerRemoved: () => tabs.agentSenderFrames.releaseHistoryIfUnobserved(),
    lastListenerRemoved: () => tabs.agentStatusHeartbeat.cancelPending()
  })

  const clientTabLists = new ClientTabListReads(
    {
      ...workspaceSelectors,
      projectForClient,
      getHostTabs: (...tabList) => tabs.getMobileSessionTabsForWorktree(...tabList),
      listTabs: (...tabList) => tabs.listMobileSessionTabs(...tabList)
    },
    sessionTabListOwners,
    teammateWorkspaceFrames
  )

  const callerTabLists = new CallerTabLists({
    ...workspaceSelectors,
    teammateOfTerminal: (handle) => records.teammateOfTerminalHandle(handle)
  })

  const statusTabLists = new StatusTabListLookup({
    getBots,
    getChatPerson: (sessionId) => chats().chatTabPerson(sessionId),
    getPtyIdForHandle: (handle) => records.getTerminalPtyIdForHandle(handle),
    getPty: (ptyId) => records.ptysById.get(ptyId),
    getPtyForPane: (paneKey) => records.getPtyRecordForPaneKey(paneKey),
    getWorktreeIdForPane: (paneKey) => records.getTerminalWorktreeIdForPaneKey(paneKey),
    getSnapshots: () => tabs.mobileSessionTabsByWorktree
  })

  return {
    sessionTabListOwners,
    teammateWorkspaceFrames,
    mobileSessionTabListeners,
    clientTabLists,
    callerTabLists,
    statusTabLists
  }
}
