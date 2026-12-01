import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { summarizeActiveWorkspaceFilters } from '../../../../../../shared/workspace-view/workspace-row-filters'
import { getSettingsFocusedExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  indexHiddenProjects,
  NO_HIDDEN_PROJECTS,
  withoutHiddenRepos
} from '../../../../../../shared/project/catalog/hidden-projects'
import { selectSidebarFilterState, sidebarWorkspaceRowFilters } from './sidebar-filter-actions'

const EMPTY_REPO_IDS: readonly string[] = []

export function useWorkspaceOptionsFilterBadge(): {
  hasAnyFilter: boolean
  activeFilterCount: number
  hasUnavailableProjectFilter: boolean
} {
  const filterState = useAppStore(selectSidebarFilterState)
  const repos = useAppStore((s) => s.repos)
  const defaultHostId = useAppStore((s) => getSettingsFocusedExecutionHostId(s.settings))
  const summary = useMemo(
    () =>
      summarizeActiveWorkspaceFilters(
        sidebarWorkspaceRowFilters(filterState),
        filterState.filterRepoIds.length === 0
          ? EMPTY_REPO_IDS
          : withoutHiddenRepos(repos).map((repo) => repo.id),
        filterState.filterRepoIds.length === 0
          ? NO_HIDDEN_PROJECTS
          : indexHiddenProjects(repos, defaultHostId)
      ),
    [filterState, repos, defaultHostId]
  )
  return {
    ...summary,
    hasAnyFilter: summary.activeFilterCount > 0
  }
}
