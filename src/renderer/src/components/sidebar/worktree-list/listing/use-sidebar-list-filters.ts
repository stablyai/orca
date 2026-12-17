import {
  canHidePoppedOut,
  isProjectWindow,
  isSingleWorkspaceWindow,
  isTabWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  selectSidebarFilterState,
  sidebarHasActiveFilters
} from '../controls/sidebar-filter-actions'
import { clearSidebarFiltersKeepingActiveRow } from '../controls/sleeping-workspaces-visibility'

export function useSidebarListFilters() {
  const tabWindow = isTabWindow()
  const projectScoped = isProjectWindow() || isSingleWorkspaceWindow()
  const ignorePoppedOut = !canHidePoppedOut()
  const filterState = useAppStoreFields(
    [
      'showSleepingWorkspaces',
      'filterRepoIds',
      'hideDefaultBranchWorkspace',
      'hideAutomationGeneratedWorkspaces',
      'hideCliCreatedWorkspaces',
      'hideDetachedHeadWorkspaces',
      'hideWorkspacesFromOtherDevices',
      'hidePoppedOutWorkspaces',
      'alwaysShowDefaultBranchWorkspace',
      'visibleWorkspaceHostIds',
      'workspaceHostScope'
    ],
    selectSidebarFilterState
  )

  return {
    filterState,
    hasFilters: tabWindow
      ? false
      : sidebarHasActiveFilters(filterState, {
          ignoreProjectAndHost: projectScoped,
          ignorePoppedOut
        }),
    clearFilters: clearSidebarFiltersKeepingActiveRow,
    projectScoped,
    ignorePoppedOut
  }
}
