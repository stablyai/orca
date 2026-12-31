import { useProjectFilterIndex } from '@/store/projects/use-project-filter'
import { useMemo } from 'react'
import {
  canHidePoppedOut,
  isSecondaryAppWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { summarizeActiveWorkspaceFilters } from '../../../../../../shared/workspace-view/workspace-row-filters'
import { isRepoHidden } from '../../../../../../shared/project/catalog/hidden-projects'
import {
  selectSidebarFilterState,
  sidebarWorkspaceRowFilters
} from '@/lib/workspace/sidebar-visibility/sidebar-filter-actions'

export function useWorkspaceOptionsFilterBadge(): {
  hasAnyFilter: boolean
  activeFilterCount: number
  /** Those that pick workspaces, without the project and host pickers. */
  workspaceFilterCount: number
  showClearProjectFilter: boolean
} {
  const projectScoped = isSecondaryAppWindow()
  const canHide = canHidePoppedOut()
  const raw = useAppStore(selectSidebarFilterState)
  const index = useProjectFilterIndex(false, !projectScoped && raw.filterRepoIds.length > 0)
  const filterState = useMemo(
    () => ({ ...raw, filterRepoIds: index.representatives(raw.filterRepoIds) }),
    [raw, index]
  )
  const repos = useAppStoreFields(['filterRepoIds', 'repos'], (s) =>
    !projectScoped && s.filterRepoIds.length > 0 ? s.repos : null
  )
  const { listedRepoIds, hiddenRepoIds } = useMemo(() => {
    const listedRepoIds: string[] = []
    const hiddenRepoIds = new Set<string>()
    if (repos) {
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
    return { listedRepoIds: index.representatives(listedRepoIds), hiddenRepoIds }
  }, [repos, index])
  return useMemo(() => {
    const summarize = (ignoreProjectAndHost: boolean) =>
      summarizeActiveWorkspaceFilters(
        sidebarWorkspaceRowFilters(filterState, { ignoreProjectAndHost }),
        listedRepoIds,
        (id) => hiddenRepoIds.has(id)
      )
    const { activeFilterCount, showClearProjectFilter } = summarize(projectScoped)
    const poppedOutCount = canHide && filterState.hidePoppedOutWorkspaces === true ? 1 : 0
    const totalActiveFilterCount = activeFilterCount + poppedOutCount
    return {
      hasAnyFilter: totalActiveFilterCount > 0,
      activeFilterCount: totalActiveFilterCount,
      workspaceFilterCount: summarize(true).activeFilterCount + poppedOutCount,
      showClearProjectFilter: !projectScoped && showClearProjectFilter
    }
  }, [canHide, filterState, listedRepoIds, hiddenRepoIds, projectScoped])
}
