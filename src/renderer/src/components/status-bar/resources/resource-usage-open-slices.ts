import { useState } from 'react'
import { useAppStoreFieldsWhen, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { createPtyTabBindingSelector } from './pty/resource-pty-tab-bindings'
import {
  selectWorktreesByRepo,
  selectFolderWorkspaces
} from '../../../store/workspaces/catalog/workspace-record-fields'
import type { AppState } from '../../../store/types'
import { getIndexedAllWorktrees } from '../../../store/slices/worktrees/listing/worktree-catalog-index'
import { NO_ACTIVITY_STAMPS } from '../../../store/slices/worktrees/session/workspace-activity-stamps'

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

export function useResourceUsageOpenSlices({
  viewActive,
  bindingsActive,
  ptyViewActive,
  localResourcesActive
}: {
  viewActive: boolean
  bindingsActive: boolean
  ptyViewActive: boolean
  localResourcesActive: boolean
}) {
  const [selectPtyTabBindings] = useState(createPtyTabBindingSelector)
  const bindings = useAppStoreFieldsWhen(
    bindingsActive,
    ['tabsByWorktree', 'ptyIdsByTabId', 'terminalLayoutsByTabId', 'deferredSshSessionIdsByTabId'],
    // oxlint-disable-next-line app-store-performance/no-whole-hot-map-selector -- the open panel matches every session to its tab and pane, including deferred SSH sessions.
    (state) => state,
    null
  )
  const tabsByWorktree = bindings?.tabsByWorktree ?? EMPTY_TABS_BY_WORKTREE
  const ptyIdsByTabId = bindings?.ptyIdsByTabId ?? EMPTY_PTY_IDS_BY_TAB_ID
  const terminalLayoutsByTabId =
    bindings?.terminalLayoutsByTabId ?? EMPTY_TERMINAL_LAYOUTS_BY_TAB_ID
  // A pending SSH reattach can be the only evidence for a live remote session.
  const deferredSshSessionIdsByTabId =
    bindings?.deferredSshSessionIdsByTabId ?? EMPTY_DEFERRED_SSH_SESSION_IDS_BY_TAB_ID
  const browserTabsByWorktree = useAppStoreKeyWhen(
    localResourcesActive,
    'browserTabsByWorktree',
    // oxlint-disable-next-line app-store-performance/no-whole-hot-map-selector -- local Resources attributes browser usage across all workspaces.
    (state) => state,
    EMPTY_BROWSER_TABS_BY_WORKTREE
  )
  const recent = useAppStoreFieldsWhen(
    ptyViewActive,
    ['runtimePaneTitlesByTabId', 'worktreeActivityStamps', 'folderActivityStamps'],
    // oxlint-disable-next-line app-store-performance/no-whole-hot-map-selector -- the PTY list shows live pane titles across every workspace.
    (state) => state,
    null
  )
  const catalog = useAppStoreFieldsWhen(
    viewActive,
    ['repos', 'folderWorkspaces', 'projectGroups', 'worktreesByRepo'],
    (state) => state,
    null
  )
  const gitWorktrees = catalog
    ? getIndexedAllWorktrees(selectWorktreesByRepo(catalog))
    : EMPTY_WORKTREES
  return {
    repos: catalog?.repos ?? EMPTY_REPOS,
    folders: catalog ? selectFolderWorkspaces(catalog) : EMPTY_FOLDER_WORKSPACES,
    projectGroups: catalog?.projectGroups ?? EMPTY_PROJECT_GROUPS,
    gitWorktrees,
    tabsByWorktree,
    ptyIdsByTabId,
    terminalLayoutsByTabId,
    browserTabsByWorktree,
    deferredSshSessionIdsByTabId,
    ptyTabsByWorktree: selectPtyTabBindings(
      ptyViewActive ? tabsByWorktree : EMPTY_TABS_BY_WORKTREE
    ),
    runtimePaneTitles: recent?.runtimePaneTitlesByTabId ?? EMPTY_RUNTIME_PANE_TITLES_BY_TAB_ID,
    worktreeActivityStamps: recent?.worktreeActivityStamps ?? NO_ACTIVITY_STAMPS,
    folderActivityStamps: recent?.folderActivityStamps ?? NO_ACTIVITY_STAMPS
  }
}
