import {
  canHidePoppedOut,
  isSecondaryAppWindow,
  isTabWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  SIDEBAR_FILTER_KEYS,
  selectSidebarFilterState,
  sidebarHasActiveFilters
} from '@/lib/workspace/sidebar-visibility/sidebar-filter-actions'
import { clearSidebarFiltersKeepingActiveRow } from '../controls/sleeping-workspaces-visibility'

export function useSidebarListFilters() {
  const tabWindow = isTabWindow()
  const projectScoped = isSecondaryAppWindow()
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
