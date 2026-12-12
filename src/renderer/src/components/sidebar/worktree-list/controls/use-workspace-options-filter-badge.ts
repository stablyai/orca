import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { summarizeActiveWorkspaceFilters } from '../../../../../../shared/workspace-view/workspace-row-filters'
import { isRepoHidden } from '../../../../../../shared/project/catalog/hidden-projects'
import { selectSidebarFilterState, sidebarWorkspaceRowFilters } from './sidebar-filter-actions'

const EMPTY_REPOS: never[] = []

export function useWorkspaceOptionsFilterBadge(): {
  hasAnyFilter: boolean
  activeFilterCount: number
  showClearProjectFilter: boolean
} {
  const filterState = useAppStore(selectSidebarFilterState)
  const repos = useAppStore((s) => (s.filterRepoIds.length > 0 ? s.repos : EMPTY_REPOS))
  const hasProjectSelection = filterState.filterRepoIds.length > 0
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
    const { activeFilterCount, showClearProjectFilter } = summarizeActiveWorkspaceFilters(
      sidebarWorkspaceRowFilters(filterState),
      listedRepoIds,
      (id) => hiddenRepoIds.has(id)
    )
    return { hasAnyFilter: activeFilterCount > 0, activeFilterCount, showClearProjectFilter }
  }, [filterState, listedRepoIds, hiddenRepoIds])
}
