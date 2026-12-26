import type { WorkspaceAndProjectStateModel } from './use-mobile-tasks-workspace-and-project-state'
import {
  filterGitHubProjectRowsForRepos,
  findRepoForGitHubProjectRepository
} from './github-project-repo-match'
import { githubProjectHost } from '../../../../src/shared/github/projects/project-identity'
import { hasSettledHostRepoList } from '../repositories/host-repo-list'
import { isHostedTaskRepo, listTaskSourceRepos } from '../repositories/hosted-repo-selection'
import { useCallback, useMemo } from 'react'
import { getTaskProjectPickerGroups } from '../../../../src/shared/work-items/task-repo-selection'
import {
  groupRows,
  sortRows,
  type ProjectGroup
} from '../../../../src/shared/github/projects/project-group-sort'

import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'
import type { ProjectListEntry } from '../task-list/mobile-tasks-options'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import { groupDetailComments } from '../item-detail/mobile-tasks-item-comments'
import {
  normalizeProjectTableForMobileSort,
  projectFieldVisibilityKey,
  projectSummaryFields
} from './mobile-tasks-project-fields'
import { pickerRepos } from '../../../../src/shared/project/catalog/hidden-projects'

export function useMobileTasksProjectProjection(model: WorkspaceAndProjectStateModel) {
  const {
    actionItem,
    client,
    collapsedGitHubProjectGroups,
    connState,
    githubProjectHiddenFieldIdsByView,
    githubProjectSettings,
    githubProjectSortOverride,
    githubProjectTable,
    githubRepoSlugCache,
    linearStatusPickerItem,
    projectRowDetail,
    repoList,
    repos,
    effectiveRepoIds,
    taskStateHydrated,
    tasksSupportState
  } = model
  // Memoize grouping so detail-text edits do not regroup unchanged comments.
  const projectDetailCommentGroups = useMemo(
    () =>
      groupDetailComments(projectRowDetail?.provider === 'github' ? projectRowDetail.comments : []),
    [projectRowDetail]
  )
  const linearMetadataItem = actionItem?.provider === 'linear' ? actionItem : linearStatusPickerItem
  const tasksSupported =
    connState === 'connected' &&
    client != null &&
    tasksSupportState.kind === 'supported' &&
    tasksSupportState.client === client
  const tasksUnsupported =
    connState === 'connected' &&
    client != null &&
    tasksSupportState.kind === 'unsupported' &&
    tasksSupportState.client === client
  const taskUiReady = tasksSupported && taskStateHydrated
  const activeGitHubProject = githubProjectSettings.activeProject
  const activeGitHubProjectHost = githubProjectHost(
    githubProjectTable?.project.host ?? activeGitHubProject?.host
  )
  const hostedRepos = useMemo(() => repos.filter(isHostedTaskRepo), [repos])
  // Hidden projects stay out of the Start work picker, as desktop's composer does.
  const workspaceRepos = useMemo(() => pickerRepos(repos), [repos])
  const reposById = useMemo(() => new Map(repos.map((repo) => [repo.id, repo])), [repos])
  const selectedHostedRepos = useMemo(
    () => listTaskSourceRepos(hostedRepos, effectiveRepoIds),
    [effectiveRepoIds, hostedRepos]
  )
  // One repo per project, as desktop matches Project rows: the selected twin, else the local one.
  const projectRowRepos = useMemo(
    () => getTaskProjectPickerGroups(hostedRepos, effectiveRepoIds).map((group) => group.repo),
    [effectiveRepoIds, hostedRepos]
  )
  const findProjectRowRepo = useCallback(
    // `githubHost` is the Project host an earlier lookup used, for a row that outlives a Project switch.
    (row: GitHubProjectRow, githubHost?: string): RepoSummary | null =>
      findRepoForGitHubProjectRepository(
        row.content.repository,
        projectRowRepos,
        githubRepoSlugCache,
        githubHost ?? activeGitHubProjectHost
      ),
    [activeGitHubProjectHost, githubRepoSlugCache, projectRowRepos]
  )
  // Empty every() is true before repos load; consult resource readiness before claiming No project items.
  const githubProjectRepoSlugReady = useMemo(
    () =>
      hasSettledHostRepoList(repoList.state) &&
      hostedRepos.every((repo) => {
        const cached = githubRepoSlugCache[repo.id]
        return cached !== undefined && cached.path === repo.path
      }),
    [githubRepoSlugCache, hostedRepos, repoList.state]
  )
  const visibleGitHubProjectRows = useMemo(
    () =>
      githubProjectTable
        ? filterGitHubProjectRowsForRepos(
            githubProjectTable.rows,
            projectRowRepos,
            githubRepoSlugCache,
            activeGitHubProjectHost
          )
        : [],
    [activeGitHubProjectHost, githubProjectTable, githubRepoSlugCache, projectRowRepos]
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
  const githubProjectListEntries = useMemo<ProjectListEntry[]>(() => {
    const grouped = githubProjectTable?.selectedView.groupByFields?.[0] != null
    if (!grouped) {
      return visibleGitHubProjectGroups.flatMap((group) =>
        group.rows.map((row) => ({
          type: 'row' as const,
          row: row as unknown as GitHubProjectRow
        }))
      )
    }
    return visibleGitHubProjectGroups.flatMap((group) => {
      const collapsed = collapsedGitHubProjectGroups.has(group.key)
      const header: ProjectListEntry = { type: 'group', group, collapsed }
      if (collapsed) {
        return [header]
      }
      return [
        header,
        ...group.rows.map((row) => ({
          type: 'row' as const,
          row: row as unknown as GitHubProjectRow
        }))
      ]
    })
  }, [collapsedGitHubProjectGroups, githubProjectTable, visibleGitHubProjectGroups])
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
    ...model,
    projectDetailCommentGroups,
    linearMetadataItem,
    tasksSupported,
    tasksUnsupported,
    taskUiReady,
    activeGitHubProject,
    activeGitHubProjectHost,
    hostedRepos,
    workspaceRepos,
    reposById,
    selectedHostedRepos,
    findProjectRowRepo,
    githubProjectRepoSlugReady,
    visibleGitHubProjectRows,
    visibleGitHubProjectGroups,
    githubProjectListEntries,
    githubProjectAvailableSummaryFields,
    githubProjectFieldVisibilityScope,
    githubProjectHiddenFieldIds,
    githubProjectSummaryFields
  }
}

export type ProjectProjectionModel = ReturnType<typeof useMobileTasksProjectProjection>
