import { seedPendingRuntimeRepoRemovals } from '@/store/repos/pending-runtime-repo-removals'
import { replayPendingRuntimeRepoRemovalsForReadyServers } from '@/store/repos/pending-runtime-repo-removal-replay'
import {
  DEFAULT_HIDE_SLEEPING_WORKSPACES,
  DEFAULT_SHOW_SLEEPING_WORKSPACES
} from '../../../../shared/workspace-view/sleeping-workspace-visibility'
import { DEFAULT_STATUS_BAR_ITEMS } from '../../../../shared/status-bar/status-bar-defaults'
import { DEFAULT_WORKTREE_CARD_PROPERTIES } from '../../../../shared/worktree/row-display/card-properties'
import { isMainWindow, isTabWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { restoreBotFolderOrigins } from '@/app-shell/window-ownership/bot-folder-arrivals'
import { parseBotFolderOrigins } from '#shared/ui-chrome/window-chrome-ui-state'
import type { WindowFolds } from '#shared/window-ownership/window-claims'
import type { PersistedUIState } from '../../../../shared/orca-profiles/persisted-ui-state-types'

export function hydratePersistedUIAfterStartupRead({
  persistedUI,
  cancelled,
  hydratePersistedUI
}: {
  persistedUI: PersistedUIState & Pick<WindowFolds, 'botFolderOrigins'>
  cancelled: boolean
  hydratePersistedUI: (ui: PersistedUIState, source?: 'startup' | 'sync') => void
}): boolean {
  if (cancelled) {
    return false
  }

  // Before any catalog merge, so a server that still lists a removed project cannot re-add it.
  seedPendingRuntimeRepoRemovals(persistedUI.pendingRuntimeRepoRemovals)
  replayPendingRuntimeRepoRemovalsForReadyServers()
  // Secondary windows always show their workspace workbench, never main-only top-level pages.
  hydratePersistedUI(
    !isMainWindow() ? { ...persistedUI, activeView: 'terminal' } : persistedUI,
    'startup'
  )
  const origins = parseBotFolderOrigins(persistedUI.botFolderOrigins)
  if (origins?.length) {
    restoreBotFolderOrigins(origins)
  }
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
    sidebarOpen: !isTabWindow(),
    sidebarWidth: 280,
    rightSidebarOpen: !isTabWindow(),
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
    hideDefaultBranchWorkspace: false,
    hideCliCreatedWorkspaces: false,
    hideDetachedHeadWorkspaces: false,
    hidePoppedOutWorkspaces: false,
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
