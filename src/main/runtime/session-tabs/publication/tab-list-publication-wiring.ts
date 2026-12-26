import { HEADLESS_RUNTIME_WINDOW_ID } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { ClientHostedPageReconciliationWindow } from '../../browser/client-pages/client-hosted-page-reconciliation-window'
import { SessionTabsInventoryPublication } from '../inventory/session-tabs-inventory-publication'
import { AgentSenderFrames } from './agent-sender-frames'
import type { HeldTabLists } from './held-tab-lists'
import { HostedPageListDelivery } from './hosted-page-list-delivery'
import type { MobileSessionTabListeners } from './mobile-session-tab-listeners'
import type { SessionTabLists, SessionTabListsDeps } from './session-tab-lists-contract'
import { SessionTabsPublication } from './session-tabs-publication'
import type { TabListTouches } from './tab-list-touches'
import type { WorkspaceTabFrames } from './workspace-tab-frames'

type PublishedTabLists = {
  readonly lists: HeldTabLists
  readonly listeners: MobileSessionTabListeners
  readonly hostedPages: ClientHostedPageReconciliationWindow
  projectForClient: WorkspaceTabFrames['projectForClient']
  touch: TabListTouches['touch']
}

/** How a held tab list reaches the clients that follow it. */
export function createTabListPublication(
  { window, agents, browser }: Pick<SessionTabListsDeps, 'window' | 'agents' | 'browser'>,
  tabs: SessionTabLists,
  { lists, listeners, hostedPages, projectForClient, touch }: PublishedTabLists
) {
  const sessionTabsInventoryPublication = new SessionTabsInventoryPublication({
    getGraphStatus: () => window.graphStatus,
    getRendererGraphEpoch: () => window.rendererGraphEpoch
  })

  const agentSenderFrames = new AgentSenderFrames({
    senders: agents.agentProjections.senders,
    listeners,
    windowReadsSenders: () =>
      window.authoritativeWindowId !== null &&
      window.authoritativeWindowId !== HEADLESS_RUNTIME_WINDOW_ID &&
      window.graphStatus !== 'unavailable',
    listedWorktreeIds: () => lists.byWorkspace.keys(),
    touchHostTabList: (worktreeId) => touch({ workspaceId: worktreeId, holder: undefined })
  })

  const sessionTabsPublication = new SessionTabsPublication({
    listeners,
    snapshots: lists.byWorkspace,
    inventory: sessionTabsInventoryPublication,
    senderFrames: agentSenderFrames,
    rows: {
      captureProjection: () => tabs.getMobileSessionProjectionHost(),
      toResult: (snapshot, projection) => tabs.toMobileSessionTabsResult(snapshot, projection),
      projectForClient
    },
    listNameOf: (...client) => tabs.sessionTabListOwners.listNameOf(...client),
    flushBrowserMetadata: (worktreeId) => browser.publishPendingBrowserMetadata(worktreeId),
    notifyWorkspaceRemoved: (worktreeId) => tabs.notifyMobileSessionTabsRemoved(worktreeId)
  })

  const hostedPageLists = new HostedPageListDelivery({
    reconciliation: hostedPages,
    listeners,
    publication: sessionTabsPublication,
    listOf: (...client) => tabs.sessionTabListOwners.listNameOf(...client),
    readTabs: (...tabList) => tabs.getMobileSessionTabsForWorktree(...tabList)
  })

  return {
    sessionTabsInventoryPublication,
    agentSenderFrames,
    sessionTabsPublication,
    hostedPageLists
  }
}
