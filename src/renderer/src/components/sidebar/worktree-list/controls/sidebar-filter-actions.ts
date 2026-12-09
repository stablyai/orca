import {
  activeWorkspaceRowFilterKeys,
  NO_WORKSPACE_ROW_FILTERS,
  type WorkspaceRowFilters
} from '../../../../../../shared/workspace-view/workspace-row-filters'
import { resolveVisibleWorkspaceHostIds } from '../../../../../../shared/workspace-view/workspace-host-visibility'
import { DEFAULT_INACTIVE_WORKSPACE_DAYS } from '../../../../../../shared/workspace-view/inactive-workspace-visibility'
import type { AppState } from '../../../../store/types'
import type {
  ExecutionHostId,
  ExecutionHostScope
} from '../../../../../../shared/execution-host/execution-host'

export type SidebarFilterState = {
  showSleepingWorkspaces: boolean
  filterRepoIds: readonly string[]
  hideDefaultBranchWorkspace: boolean
  hideAutomationGeneratedWorkspaces: boolean
  hideCliCreatedWorkspaces: boolean
  hideDetachedHeadWorkspaces: boolean
  hideWorkspacesFromOtherDevices: boolean
  /** Absent means off. */
  hideInactiveWorkspaces?: boolean
  inactiveWorkspaceDays?: number
  /** Keeps each project's main workspace out of the "Hide sleeping" sweep; absent means on. */
  alwaysShowDefaultBranchWorkspace?: boolean
  visibleWorkspaceHostIds?: readonly ExecutionHostId[] | null
  workspaceHostScope?: ExecutionHostScope
}

export function sidebarWorkspaceRowFilters(state: SidebarFilterState): WorkspaceRowFilters {
  return {
    hideSleepingWorkspaces: !state.showSleepingWorkspaces,
    alwaysShowDefaultBranchWorkspace: state.alwaysShowDefaultBranchWorkspace,
    hideInactiveWorkspaces: state.hideInactiveWorkspaces === true,
    inactiveWorkspaceDays: state.inactiveWorkspaceDays ?? DEFAULT_INACTIVE_WORKSPACE_DAYS,
    hideDefaultBranchWorkspace: state.hideDefaultBranchWorkspace,
    hideAutomationGeneratedWorkspaces: state.hideAutomationGeneratedWorkspaces,
    hideCliCreatedWorkspaces: state.hideCliCreatedWorkspaces,
    hideDetachedHeadWorkspaces: state.hideDetachedHeadWorkspaces,
    hideWorkspacesFromOtherDevices: state.hideWorkspacesFromOtherDevices,
    filterRepoIds: state.filterRepoIds,
    visibleHostIds: resolveVisibleWorkspaceHostIds(
      state.visibleWorkspaceHostIds,
      state.workspaceHostScope
    )
  }
}

let cachedSidebarFilterState: Pick<AppState, keyof SidebarFilterState> | undefined

/** The store fields behind the sidebar filters, referentially stable while unchanged. */
export function selectSidebarFilterState(
  state: AppState
): Pick<AppState, keyof SidebarFilterState> {
  if (
    cachedSidebarFilterState &&
    cachedSidebarFilterState.showSleepingWorkspaces === state.showSleepingWorkspaces &&
    cachedSidebarFilterState.filterRepoIds === state.filterRepoIds &&
    cachedSidebarFilterState.hideDefaultBranchWorkspace === state.hideDefaultBranchWorkspace &&
    cachedSidebarFilterState.hideAutomationGeneratedWorkspaces ===
      state.hideAutomationGeneratedWorkspaces &&
    cachedSidebarFilterState.hideCliCreatedWorkspaces === state.hideCliCreatedWorkspaces &&
    cachedSidebarFilterState.hideDetachedHeadWorkspaces === state.hideDetachedHeadWorkspaces &&
    cachedSidebarFilterState.hideWorkspacesFromOtherDevices ===
      state.hideWorkspacesFromOtherDevices &&
    cachedSidebarFilterState.alwaysShowDefaultBranchWorkspace ===
      state.alwaysShowDefaultBranchWorkspace &&
    cachedSidebarFilterState.hideInactiveWorkspaces === state.hideInactiveWorkspaces &&
    cachedSidebarFilterState.inactiveWorkspaceDays === state.inactiveWorkspaceDays &&
    cachedSidebarFilterState.visibleWorkspaceHostIds === state.visibleWorkspaceHostIds &&
    cachedSidebarFilterState.workspaceHostScope === state.workspaceHostScope
  ) {
    return cachedSidebarFilterState
  }
  cachedSidebarFilterState = {
    showSleepingWorkspaces: state.showSleepingWorkspaces,
    filterRepoIds: state.filterRepoIds,
    hideDefaultBranchWorkspace: state.hideDefaultBranchWorkspace,
    hideAutomationGeneratedWorkspaces: state.hideAutomationGeneratedWorkspaces,
    hideCliCreatedWorkspaces: state.hideCliCreatedWorkspaces,
    hideDetachedHeadWorkspaces: state.hideDetachedHeadWorkspaces,
    hideWorkspacesFromOtherDevices: state.hideWorkspacesFromOtherDevices,
    alwaysShowDefaultBranchWorkspace: state.alwaysShowDefaultBranchWorkspace,
    hideInactiveWorkspaces: state.hideInactiveWorkspaces,
    inactiveWorkspaceDays: state.inactiveWorkspaceDays,
    visibleWorkspaceHostIds: state.visibleWorkspaceHostIds,
    workspaceHostScope: state.workspaceHostScope
  }
  return cachedSidebarFilterState
}

export function sidebarHasActiveFilters(state: SidebarFilterState): boolean {
  return activeWorkspaceRowFilterKeys(sidebarWorkspaceRowFilters(state)).length > 0
}

export type SidebarFilterSetters = Pick<
  AppState,
  | 'setShowSleepingWorkspaces'
  | 'setAlwaysShowDefaultBranchWorkspace'
  | 'setHideInactiveWorkspaces'
  | 'setInactiveWorkspaceDays'
  | 'setHideDefaultBranchWorkspace'
  | 'setHideAutomationGeneratedWorkspaces'
  | 'setHideCliCreatedWorkspaces'
  | 'setHideDetachedHeadWorkspaces'
  | 'setHideWorkspacesFromOtherDevices'
  | 'setFilterRepoIds'
  | 'setVisibleWorkspaceHostIds'
>

/** How each shared filter returns to its default; a new filter fails to compile until listed. */
const RESET_SIDEBAR_FILTER: Record<
  keyof WorkspaceRowFilters,
  (store: SidebarFilterSetters) => void
> = {
  hideSleepingWorkspaces: (store) =>
    store.setShowSleepingWorkspaces(!NO_WORKSPACE_ROW_FILTERS.hideSleepingWorkspaces),
  alwaysShowDefaultBranchWorkspace: (store) =>
    store.setAlwaysShowDefaultBranchWorkspace(
      NO_WORKSPACE_ROW_FILTERS.alwaysShowDefaultBranchWorkspace !== false
    ),
  hideInactiveWorkspaces: (store) =>
    store.setHideInactiveWorkspaces(NO_WORKSPACE_ROW_FILTERS.hideInactiveWorkspaces),
  inactiveWorkspaceDays: (store) =>
    store.setInactiveWorkspaceDays(NO_WORKSPACE_ROW_FILTERS.inactiveWorkspaceDays),
  hideDefaultBranchWorkspace: (store) =>
    store.setHideDefaultBranchWorkspace(NO_WORKSPACE_ROW_FILTERS.hideDefaultBranchWorkspace),
  hideAutomationGeneratedWorkspaces: (store) =>
    store.setHideAutomationGeneratedWorkspaces(
      NO_WORKSPACE_ROW_FILTERS.hideAutomationGeneratedWorkspaces
    ),
  hideCliCreatedWorkspaces: (store) =>
    store.setHideCliCreatedWorkspaces(NO_WORKSPACE_ROW_FILTERS.hideCliCreatedWorkspaces),
  hideDetachedHeadWorkspaces: (store) =>
    store.setHideDetachedHeadWorkspaces(NO_WORKSPACE_ROW_FILTERS.hideDetachedHeadWorkspaces),
  hideWorkspacesFromOtherDevices: (store) =>
    store.setHideWorkspacesFromOtherDevices(
      NO_WORKSPACE_ROW_FILTERS.hideWorkspacesFromOtherDevices
    ),
  filterRepoIds: (store) => store.setFilterRepoIds([...NO_WORKSPACE_ROW_FILTERS.filterRepoIds]),
  visibleHostIds: (store) => store.setVisibleWorkspaceHostIds(null)
}

/** Reset only active filters so an unfiltered click performs no writes. */
export function clearSidebarFilters(state: SidebarFilterState, store: SidebarFilterSetters): void {
  for (const key of activeWorkspaceRowFilterKeys(sidebarWorkspaceRowFilters(state))) {
    RESET_SIDEBAR_FILTER[key](store)
  }
}
