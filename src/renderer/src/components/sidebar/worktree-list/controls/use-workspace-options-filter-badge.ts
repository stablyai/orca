import { useMemo } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import {
  isMainWindow,
  isProjectWindow,
  isSingleWorkspaceWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { summarizeActiveWorkspaceFilters } from '../../../../../../shared/workspace-view/workspace-row-filters'
import { isRepoHidden } from '../../../../../../shared/project/catalog/hidden-projects'
import { selectSidebarFilterState, sidebarWorkspaceRowFilters } from './sidebar-filter-actions'

export function useWorkspaceOptionsFilterBadge(): {
  hasAnyFilter: boolean
  activeFilterCount: number
  showClearProjectFilter: boolean
} {
  const projectScoped = isProjectWindow() || isSingleWorkspaceWindow()
  const canHidePoppedOut = isMainWindow() && !isPairedWebClientWindow()
  const filterState = useAppStore(selectSidebarFilterState)
  const repos = useAppStore((s) => s.repos)
  const hasProjectSelection = !projectScoped && filterState.filterRepoIds.length > 0
  const { listedRepoIds, hiddenRepoIds } = useMemo(() => {
    const listedRepoIds: string[] = []
    const hiddenRepoIds = new Set<string>()
    if (hasProjectSelection) {
      for (const repo of repos) {
        if (isRepoHidden(repo)) {
          hiddenRepoIds.add(repo.id)
        } else {
          listedRepoIds.push(repo.id)
        }
      }
      if (hiddenRepoIds.size > 0) {
        // A project ID is fully hidden only when every registration is hidden.
        for (const id of listedRepoIds) {
          hiddenRepoIds.delete(id)
        }
      }
    }
    return { listedRepoIds, hiddenRepoIds }
  }, [hasProjectSelection, repos])
  return useMemo(() => {
    const { activeFilterCount, projectFilterCount, selectedRepoCount } =
      summarizeActiveWorkspaceFilters(
        sidebarWorkspaceRowFilters(filterState, { ignoreProjectAndHost: projectScoped }),
        listedRepoIds,
        (id) => hiddenRepoIds.has(id)
      )
    const poppedOutCount = canHidePoppedOut && filterState.hidePoppedOutWorkspaces === true ? 1 : 0
    const totalActiveFilterCount = activeFilterCount + poppedOutCount
    return {
      hasAnyFilter: totalActiveFilterCount > 0,
      activeFilterCount: totalActiveFilterCount,
      showClearProjectFilter:
        !projectScoped &&
        projectFilterCount > 0 &&
        (listedRepoIds.length <= 1 || selectedRepoCount === 0)
    }
  }, [canHidePoppedOut, filterState, listedRepoIds, hiddenRepoIds, projectScoped])
}
