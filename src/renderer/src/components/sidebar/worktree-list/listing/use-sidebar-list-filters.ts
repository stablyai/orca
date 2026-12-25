import {
  canHidePoppedOut,
  isProjectWindow,
  isSingleWorkspaceWindow,
  isTabWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  SIDEBAR_FILTER_KEYS,
  selectSidebarFilterState,
  sidebarHasActiveFilters
} from '../controls/sidebar-filter-actions'
import { clearSidebarFiltersKeepingActiveRow } from '../controls/sleeping-workspaces-visibility'

export function useSidebarListFilters() {
  const tabWindow = isTabWindow()
  const projectScoped = isProjectWindow() || isSingleWorkspaceWindow()
  const ignorePoppedOut = !canHidePoppedOut()
  const filterState = useAppStoreFields(SIDEBAR_FILTER_KEYS, selectSidebarFilterState)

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
