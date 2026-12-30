import { useMemo } from 'react'
import {
  groupRows,
  sortRows,
  type ProjectGroup
} from '../../../../src/shared/github/projects/project-group-sort'
import { githubProjectIdentityKey as githubProjectKey } from '../../../../src/shared/github/projects/project-identity'
import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'
import { filterGitHubProjectRowsForRepos } from './github-project-repo-match'
import {
  normalizeProjectTableForMobileSort,
  projectFieldVisibilityKey,
  projectSummaryFields
} from './mobile-tasks-project-fields'
import type { ProjectProjectionModel } from './use-mobile-tasks-project-projection'
import type { ProjectBoardRepositories } from './use-project-board-repositories'
import type { ProjectBoardState } from './use-project-board-state'

/** One of the view's groups; a view without grouping is a single one. A folded one hands over no rows. */
export type ProjectBoardSection = {
  key: string
  group: ProjectGroup
  closed: boolean
  data: readonly GitHubProjectRow[]
}

/** The open view, and its rows as the list shows them: in Orca, sorted, grouped, with the fields not hidden. */
export function useProjectBoardRows(
  screen: Pick<ProjectProjectionModel, 'githubRepoSlugCache' | 'hostedRepos'>,
  state: ProjectBoardState,
  repositories: Pick<ProjectBoardRepositories, 'activeGitHubProject' | 'activeGitHubProjectHost'>
) {
  const { activeGitHubProject, activeGitHubProjectHost } = repositories
  const { githubRepoSlugCache, hostedRepos } = screen
  const {
    collapsedGitHubProjectGroups,
    githubProjectHiddenFieldIdsByView,
    githubProjectSettings,
    githubProjectSortOverride,
    githubProjectTable,
    githubProjectViews
  } = state
  const activeGitHubProjectKey = activeGitHubProject ? githubProjectKey(activeGitHubProject) : null
  const activeGitHubProjectViewId = activeGitHubProjectKey
    ? githubProjectSettings.lastViewByProject[activeGitHubProjectKey]?.viewId
    : undefined
  const activeGitHubProjectView =
    githubProjectViews.find((view) => view.id === activeGitHubProjectViewId) ??
    (githubProjectTable
      ? {
          id: githubProjectTable.selectedView.id,
          number: githubProjectTable.selectedView.number,
          name: githubProjectTable.selectedView.name,
          layout: githubProjectTable.selectedView.layout
        }
      : null)
  const visibleGitHubProjectRows = useMemo(
    () =>
      githubProjectTable
        ? (filterGitHubProjectRowsForRepos(
            githubProjectTable.rows,
            hostedRepos,
            githubRepoSlugCache,
            activeGitHubProjectHost
          ) as GitHubProjectRow[])
        : [],
    [activeGitHubProjectHost, githubProjectTable, githubRepoSlugCache, hostedRepos]
  )
  const visibleGitHubProjectGroups = useMemo<ProjectGroup[]>(() => {
    if (!githubProjectTable) {
      return []
    }
    const normalizedTable = normalizeProjectTableForMobileSort(
      githubProjectTable,
      visibleGitHubProjectRows,
      githubProjectSortOverride
    )
    const sorted = sortRows(normalizedTable, normalizedTable.rows)
    return groupRows(normalizedTable, sorted)
  }, [githubProjectSortOverride, githubProjectTable, visibleGitHubProjectRows])
  const githubProjectGroupField = githubProjectTable?.selectedView.groupByFields?.[0]
  const grouped = githubProjectGroupField != null
  const githubProjectSections = useMemo<ProjectBoardSection[]>(
    () =>
      visibleGitHubProjectGroups.map((group) => {
        const closed = grouped && collapsedGitHubProjectGroups.has(group.key)
        const data = closed ? [] : (group.rows as unknown as GitHubProjectRow[])
        return { key: group.key, group, closed, data }
      }),
    [collapsedGitHubProjectGroups, grouped, visibleGitHubProjectGroups]
  )
  const githubProjectAvailableSummaryFields = useMemo(
    () => projectSummaryFields(githubProjectTable),
    [githubProjectTable]
  )
  const githubProjectFieldVisibilityScope = projectFieldVisibilityKey(githubProjectTable)
  const githubProjectHiddenFieldIds = useMemo(
    () =>
      new Set(
        githubProjectFieldVisibilityScope
          ? (githubProjectHiddenFieldIdsByView[githubProjectFieldVisibilityScope] ?? [])
          : []
      ),
    [githubProjectFieldVisibilityScope, githubProjectHiddenFieldIdsByView]
  )
  const githubProjectSummaryFields = useMemo(
    () =>
      githubProjectAvailableSummaryFields.filter(
        (field) => !githubProjectHiddenFieldIds.has(field.id)
      ),
    [githubProjectAvailableSummaryFields, githubProjectHiddenFieldIds]
  )
  return {
    activeGitHubProjectKey,
    activeGitHubProjectViewId,
    activeGitHubProjectView,
    visibleGitHubProjectRows,
    githubProjectGroupField,
    githubProjectSections,
    githubProjectAvailableSummaryFields,
    githubProjectFieldVisibilityScope,
    githubProjectHiddenFieldIds,
    githubProjectSummaryFields
  }
}

export type ProjectBoardRows = ReturnType<typeof useProjectBoardRows>
