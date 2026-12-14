import { useMemo } from 'react'
import {
  canHidePoppedOut,
  isProjectWindow,
  isSingleWorkspaceWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { summarizeActiveWorkspaceFilters } from '../../../../../../shared/workspace-view/workspace-row-filters'
import {
  countProjectGroupFilterChoices,
  UNGROUPED_PROJECT_GROUP_FILTER_ID
} from '../../../../../../shared/workspace-view/project-group-filter'
import { isRepoHidden } from '../../../../../../shared/project/catalog/hidden-projects'
import { selectSidebarFilterState, sidebarWorkspaceRowFilters } from './sidebar-filter-actions'

export function useWorkspaceOptionsFilterBadge(): {
  hasAnyFilter: boolean
  activeFilterCount: number
  showClearProjectFilter: boolean
} {
  const projectScoped = isProjectWindow() || isSingleWorkspaceWindow()
  const canHide = canHidePoppedOut()
  const filterState = useAppStore(selectSidebarFilterState)
  const repos = useAppStore((s) =>
    !projectScoped && (s.filterRepoIds.length > 0 || s.filterProjectGroupIds.length > 0)
      ? s.repos
      : null
  )
  const projectGroups = useAppStore((s) => (!projectScoped ? s.projectGroups : []))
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
    return { listedRepoIds, hiddenRepoIds }
  }, [repos])
  return useMemo(() => {
    const { activeFilterCount, showClearProjectFilter } = summarizeActiveWorkspaceFilters(
      sidebarWorkspaceRowFilters(filterState, { ignoreProjectAndHost: projectScoped }),
      listedRepoIds,
      (id) => hiddenRepoIds.has(id),
      knownGroupIds(projectGroups, repos ?? [])
    )
    const poppedOutCount = canHide && filterState.hidePoppedOutWorkspaces === true ? 1 : 0
    const totalActiveFilterCount = activeFilterCount + poppedOutCount
    return {
      hasAnyFilter: totalActiveFilterCount > 0,
      activeFilterCount: totalActiveFilterCount,
      showClearProjectFilter: !projectScoped && showClearProjectFilter
    }
  }, [canHide, filterState, listedRepoIds, hiddenRepoIds, projectScoped, projectGroups, repos])
}

function knownGroupIds(
  projectGroups: readonly { id: string }[],
  repos: readonly { projectGroupId?: string | null }[]
): string[] {
  const ids = projectGroups.map((group) => group.id)
  if (countProjectGroupFilterChoices(projectGroups, repos) > ids.length) {
    ids.push(UNGROUPED_PROJECT_GROUP_FILTER_ID)
  }
  return ids
}
