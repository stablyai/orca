import { useMemo } from 'react'
import {
  canHidePoppedOut,
  isSecondaryAppWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { Repo } from '#shared/repository/repo-types'
import { useProjectFilterEntries } from './use-project-filter-entries'
import { summarizeActiveWorkspaceFilters } from '../../../../../../shared/workspace-view/workspace-row-filters'
import { isRepoHiddenFromProjects } from '../../../../../../shared/project/catalog/hidden-projects'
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
  const filterState = useAppStore(selectSidebarFilterState)
  const repos = useAppStoreFields(['filterRepoIds', 'repos'], (s) =>
    !projectScoped && s.filterRepoIds.length > 0 ? s.repos : null
  )
  const { listedRepos, hiddenRepoIds } = useMemo(() => {
    const listedRepos: Repo[] = []
    const hiddenRepoIds = new Set<string>()
    if (repos) {
      for (const repo of repos) {
        if (isRepoHiddenFromProjects(repo)) {
          hiddenRepoIds.add(repo.id)
        } else {
          listedRepos.push(repo)
        }
      }
      if (hiddenRepoIds.size > 0) {
        // A project ID is fully hidden only when every registration is hidden.
        for (const { id } of listedRepos) {
          hiddenRepoIds.delete(id)
        }
      }
    }
    return { listedRepos, hiddenRepoIds }
  }, [repos])
  const listedProjects = useProjectFilterEntries(listedRepos)
  return useMemo(() => {
    const summarize = (ignoreProjectAndHost: boolean) =>
      summarizeActiveWorkspaceFilters(
        sidebarWorkspaceRowFilters(filterState, { ignoreProjectAndHost }),
        listedProjects,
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
  }, [canHide, filterState, listedProjects, hiddenRepoIds, projectScoped])
}
