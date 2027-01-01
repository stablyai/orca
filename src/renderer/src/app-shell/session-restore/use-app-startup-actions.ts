import { appStoreActions } from '@/store/actions'
import type { StartupActions } from '../startup/startup-actions-selector'

const STARTUP_ACTIONS: StartupActions = {
  fetchReposForAllHosts: appStoreActions.fetchReposForAllHosts,
  awaitLocalRepoCatalogSettlement: appStoreActions.awaitLocalRepoCatalogSettlement,
  fetchProjectGroupsForAllHosts: appStoreActions.fetchProjectGroupsForAllHosts,
  fetchFolderWorkspacesForAllHosts: appStoreActions.fetchFolderWorkspacesForAllHosts,
  fetchAllWorktrees: appStoreActions.fetchAllWorktrees,
  fetchWorktrees: appStoreActions.fetchWorktrees,
  fetchWorktreeLineage: appStoreActions.fetchWorktreeLineage,
  fetchOrcaProfiles: appStoreActions.fetchOrcaProfiles,
  fetchSettings: appStoreActions.fetchSettings,
  awaitOwnerWorktreeVisibilityDefaultsHydration:
    appStoreActions.awaitOwnerWorktreeVisibilityDefaultsHydration,
  fetchKeybindings: appStoreActions.fetchKeybindings,
  initGitHubCache: appStoreActions.initGitHubCache,
  hydrateWorkspaceSession: appStoreActions.hydrateWorkspaceSession,
  hydrateTabsSession: appStoreActions.hydrateTabsSession,
  hydrateEditorSession: appStoreActions.hydrateEditorSession,
  hydrateBrowserSession: appStoreActions.hydrateBrowserSession,
  fetchBrowserSessionProfiles: appStoreActions.fetchBrowserSessionProfiles,
  reconnectPersistedTerminals: appStoreActions.reconnectPersistedTerminals,
  setTerminalStartupRestorationReady: appStoreActions.setTerminalStartupRestorationReady,
  setDeferredSshReconnectTargets: appStoreActions.setDeferredSshReconnectTargets,
  removeDeferredSshReconnectTarget: appStoreActions.removeDeferredSshReconnectTarget,
  setSshConnectionState: appStoreActions.setSshConnectionState,
  hydratePersistedUI: appStoreActions.hydratePersistedUI,
  setHydrationSucceeded: appStoreActions.setHydrationSucceeded,
  pruneLastVisitedTimestamps: appStoreActions.pruneLastVisitedTimestamps,
  seedActiveWorktreeLastVisitedIfMissing: appStoreActions.seedActiveWorktreeLastVisitedIfMissing
}

export function useStartupActions(): StartupActions {
  return STARTUP_ACTIONS
}
