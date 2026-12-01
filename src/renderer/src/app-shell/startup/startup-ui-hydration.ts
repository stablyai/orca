import { DEFAULT_HIDE_DEFAULT_BRANCH_WORKSPACE } from '../../../../shared/workspace-view/default-branch-visibility'
import { seedPendingRuntimeRepoRemovals } from '@/store/repos/pending-runtime-repo-removals'
import { replayPendingRuntimeRepoRemovalsForReadyServers } from '@/store/repos/pending-runtime-repo-removal-replay'
import {
  DEFAULT_HIDE_SLEEPING_WORKSPACES,
  DEFAULT_SHOW_SLEEPING_WORKSPACES
} from '../../../../shared/workspace-view/sleeping-workspace-visibility'
import { DEFAULT_STATUS_BAR_ITEMS } from '../../../../shared/status-bar/status-bar-defaults'
import { DEFAULT_WORKTREE_CARD_PROPERTIES } from '../../../../shared/worktree/row-display/card-properties'
import type { PersistedUIState } from '../../../../shared/orca-profiles/persisted-ui-state-types'

export function hydratePersistedUIAfterStartupRead({
  persistedUI,
  cancelled,
  hydratePersistedUI
}: {
  persistedUI: PersistedUIState
  cancelled: boolean
  hydratePersistedUI: (ui: PersistedUIState, source?: 'startup' | 'sync') => void
}): boolean {
  if (cancelled) {
    return false
  }

  // Before any catalog merge, so a server that still lists a removed project cannot re-add it.
  seedPendingRuntimeRepoRemovals(persistedUI.pendingRuntimeRepoRemovals)
  replayPendingRuntimeRepoRemovalsForReadyServers()
  hydratePersistedUI(persistedUI, 'startup')
  return true
}

export function getStartupErrorFallbackUI(uiHydrated: boolean): PersistedUIState | undefined {
  if (uiHydrated) {
    return undefined
  }

  // Startup failure still needs persistedUIReady (#1158), but defaults must not replace UI loaded before a later session failure.
  return {
    lastActiveRepoId: null,
    lastActiveWorktreeId: null,
    activeView: 'terminal',
    sidebarWidth: 280,
    rightSidebarOpen: true,
    rightSidebarTab: 'explorer',
    rightSidebarExplorerView: 'files',
    rightSidebarWidth: 350,
    activityBarPosition: 'top',
    markdownTocPanelWidth: 240,
    combinedDiffFileTreeWidth: 256,
    groupBy: 'repo',
    sortBy: 'name',
    projectOrderBy: 'manual',
    showActiveOnly: false,
    hideSleepingWorkspaces: DEFAULT_HIDE_SLEEPING_WORKSPACES,
    showSleepingWorkspaces: DEFAULT_SHOW_SLEEPING_WORKSPACES,
    hideDefaultBranchWorkspace: DEFAULT_HIDE_DEFAULT_BRANCH_WORKSPACE,
    // A degraded start must not re-announce a notice the profile already answered.
    defaultBranchHiddenNoticeSeen: true,
    hideCliCreatedWorkspaces: false,
    hideDetachedHeadWorkspaces: false,
    alwaysShowDefaultBranchWorkspace: true,
    hideAutomationGeneratedWorkspaces: false,
    filterRepoIds: [],
    collapsedGroups: [],
    uiZoomLevel: 0,
    editorFontZoomLevel: 0,
    worktreeCardProperties: [...DEFAULT_WORKTREE_CARD_PROPERTIES],
    _worktreeCardModeDefaulted: true,
    statusBarItems: [...DEFAULT_STATUS_BAR_ITEMS],
    statusBarVisible: true,
    dismissedUpdateVersion: null,
    lastUpdateCheckAt: null
  }
}
