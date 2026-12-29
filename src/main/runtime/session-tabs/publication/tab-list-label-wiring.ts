import { RendererStatusBatches } from '../../session-graph/renderer-status-batches'
import { RendererStatusMembership } from '../../session-graph/renderer-status-membership'
import { windowStatusReplicaPool } from '../../session-graph/window-status-replica-pool'
import { SavedConversationTitlePublisher } from '../chat/saved-conversation-title-publication'
import { publishLaterCloseReasons } from '../terminal-retirement/closed-tab-reason-publication'
import type { SessionTabLists, SessionTabListsDeps } from './session-tab-lists-contract'
import { SessionTitlePublishers } from './session-title-publisher'
import type { TabListTouches } from './tab-list-touches'

/** Who names a tab, and the status and closing reason shown beside its name. */
export function createTabListLabels(
  deps: Pick<
    SessionTabListsDeps,
    'mainSurfaces' | 'window' | 'host' | 'records' | 'catalog' | 'sessions'
  >,
  tabs: SessionTabLists,
  touch: TabListTouches['touch']
) {
  const { mainSurfaces, window, host, records, catalog, sessions } = deps

  const sessionTitles = new SessionTitlePublishers({
    getGraphStatus: () => window.graphStatus,
    getWindowId: () => window.authoritativeWindowId,
    getRendererGeneration: () => window.graphAuthority.rendererGeneration,
    hasAuthoritativeWindow: () => window.hasAuthoritativeWindow(),
    readyWindowReports: (worktreeId) => {
      const { entries, views } = window.graphAuthority.publishers
      // A reloading window keeps its last views while another window holds the graph ready.
      return [...entries.values()].some(
        ({ windowId, status }) => status === 'ready' && views.windowReports(windowId, worktreeId)
      )
    },
    isCurrentPublisher: (...publisher) =>
      window.graphAuthority.publishers.isCurrentPublisher(...publisher),
    getRows: () => tabs.mobileSessionTabsByWorktree,
    getAcceptedWindowRows: () => tabs.acceptedWindowSnapshots,
    mainWritesRows: (worktreeId) => tabs.mainWritesSessionRows(worktreeId),
    captureMainOwnership: () => tabs.captureMainOwnership(),
    mainHasStarted: () => mainSurfaces.started !== null,
    touchTabList: touch
  })

  const savedConversationTitles = new SavedConversationTitlePublisher({
    getStore: () => host.store,
    tryGetHostId: (workspaceId) => sessions.findSessionHostId(workspaceId),
    peekWorktrees: () => catalog.resolvedWorktrees.peek()?.worktrees,
    getSnapshots: () => tabs.mobileSessionTabsByWorktree,
    storeSnapshot: (workspaceId, snapshot) =>
      tabs.storeMobileSessionSnapshot(workspaceId, snapshot),
    emitSnapshot: (snapshot) => tabs.emitMobileSessionTabsSnapshot(snapshot)
  })

  publishLaterCloseReasons({
    getStore: () => host.store,
    getSession: (worktreeId) => sessions.getWorkspaceSessionForWorktree(worktreeId),
    getSnapshots: () => tabs.mobileSessionTabsByWorktree,
    storeSnapshot: (worktreeId, snapshot) => tabs.storeMobileSessionSnapshot(worktreeId, snapshot),
    schedule: (worktreeId) => tabs.sessionTabsPublication.schedule(worktreeId)
  })

  const rendererStatusBatches = new RendererStatusBatches({
    authority: window.graphAuthority,
    snapshots: tabs.mobileSessionTabsByWorktree,
    statusReplicas: () => windowStatusReplicaPool(host.key),
    hasTerminalStatusListeners: () => tabs.mobileSessionTabListeners.hearTerminalStatus(),
    scheduleTabsChanged: (worktreeId) => tabs.sessionTabsPublication.schedule(worktreeId)
  })

  const rendererStatusMembership = new RendererStatusMembership({
    terminals: records.terminalIdentity,
    snapshots: tabs.mobileSessionTabsByWorktree,
    acceptedRendererSnapshots: tabs.acceptedWindowSnapshots,
    getLeafKey: (tabId, leafId) => records.getLeafKey(tabId, leafId),
    statusReplicas: () => windowStatusReplicaPool(host.key),
    captureMainOwnership: () => tabs.captureMainOwnership(),
    mainOwnedWorkspaces: () => mainSurfaces.started?.ownedWorkspaces() ?? null
  })

  return {
    sessionTitles,
    savedConversationTitles,
    rendererStatusBatches,
    rendererStatusMembership
  }
}
