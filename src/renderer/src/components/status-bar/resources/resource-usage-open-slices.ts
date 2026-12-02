import {
  selectWorktreesByRepo,
  selectFolderWorkspaces
} from '../../../store/workspaces/catalog/workspace-record-fields'
import type { AppState } from '../../../store/types'
import { getIndexedAllWorktrees } from '../../../store/slices/worktrees/listing/worktree-catalog-index'
import {
  NO_ACTIVITY_STAMPS,
  type ActivityStamps
} from '../../../store/slices/worktrees/session/workspace-activity-stamps'

const EMPTY_TABS_BY_WORKTREE: AppState['tabsByWorktree'] = {}
const EMPTY_PTY_IDS_BY_TAB_ID: AppState['ptyIdsByTabId'] = {}
const EMPTY_TERMINAL_LAYOUTS_BY_TAB_ID: AppState['terminalLayoutsByTabId'] = {}
const EMPTY_DEFERRED_SSH_SESSION_IDS_BY_TAB_ID: AppState['deferredSshSessionIdsByTabId'] = {}
const EMPTY_RUNTIME_PANE_TITLES_BY_TAB_ID: AppState['runtimePaneTitlesByTabId'] = {}
const EMPTY_BROWSER_TABS_BY_WORKTREE: AppState['browserTabsByWorktree'] = {}
const EMPTY_REPOS: AppState['repos'] = []
const EMPTY_FOLDER_WORKSPACES: AppState['folderWorkspaces'] = []
const EMPTY_PROJECT_GROUPS: AppState['projectGroups'] = []
const EMPTY_WORKTREES: ReturnType<typeof getIndexedAllWorktrees> = []

export function getResourceUsageTabsByWorktree(
  state: Pick<AppState, 'tabsByWorktree'>,
  open: boolean
): AppState['tabsByWorktree'] {
  return open ? state.tabsByWorktree : EMPTY_TABS_BY_WORKTREE
}

export function getResourceUsagePtyIdsByTabId(
  state: Pick<AppState, 'ptyIdsByTabId'>,
  open: boolean
): AppState['ptyIdsByTabId'] {
  return open ? state.ptyIdsByTabId : EMPTY_PTY_IDS_BY_TAB_ID
}

export function getResourceUsageTerminalLayoutsByTabId(
  state: Pick<AppState, 'terminalLayoutsByTabId'>,
  open: boolean
): AppState['terminalLayoutsByTabId'] {
  return open ? state.terminalLayoutsByTabId : EMPTY_TERMINAL_LAYOUTS_BY_TAB_ID
}

export function getResourceUsageDeferredSshSessionIdsByTabId(
  state: Pick<AppState, 'deferredSshSessionIdsByTabId'>,
  open: boolean
): AppState['deferredSshSessionIdsByTabId'] {
  return open ? state.deferredSshSessionIdsByTabId : EMPTY_DEFERRED_SSH_SESSION_IDS_BY_TAB_ID
}

export function getResourceUsageRuntimePaneTitlesByTabId(
  state: Pick<AppState, 'runtimePaneTitlesByTabId'>,
  open: boolean
): AppState['runtimePaneTitlesByTabId'] {
  return open ? state.runtimePaneTitlesByTabId : EMPTY_RUNTIME_PANE_TITLES_BY_TAB_ID
}

export function getResourceUsageBrowserTabsByWorktree(
  state: Pick<AppState, 'browserTabsByWorktree'>,
  open: boolean
): AppState['browserTabsByWorktree'] {
  return open ? state.browserTabsByWorktree : EMPTY_BROWSER_TABS_BY_WORKTREE
}

export function getResourceUsageRepos(
  state: Pick<AppState, 'repos'>,
  open: boolean
): AppState['repos'] {
  return open ? state.repos : EMPTY_REPOS
}

export function getResourceUsageAllWorktrees(
  state: Pick<AppState, 'worktreesByRepo'>,
  open: boolean
): ReturnType<typeof getIndexedAllWorktrees> {
  return open ? getIndexedAllWorktrees(selectWorktreesByRepo(state)) : EMPTY_WORKTREES
}

export function getResourceUsageFolderWorkspaces(
  state: Pick<AppState, 'folderWorkspaces'>,
  open: boolean
): AppState['folderWorkspaces'] {
  return open ? selectFolderWorkspaces(state) : EMPTY_FOLDER_WORKSPACES
}

export function getResourceUsageProjectGroups(
  state: Pick<AppState, 'projectGroups'>,
  open: boolean
): AppState['projectGroups'] {
  return open ? state.projectGroups : EMPTY_PROJECT_GROUPS
}

export function getResourceUsageWorktreeActivityStamps(
  state: Pick<AppState, 'worktreeActivityStamps'>,
  open: boolean
): ActivityStamps {
  return open ? state.worktreeActivityStamps : NO_ACTIVITY_STAMPS
}

export function getResourceUsageFolderActivityStamps(
  state: Pick<AppState, 'folderActivityStamps'>,
  open: boolean
): ActivityStamps {
  return open ? state.folderActivityStamps : NO_ACTIVITY_STAMPS
}
