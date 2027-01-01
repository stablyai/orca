import { useMemo } from 'react'
import { githubProjectIdentityKey as githubProjectKey } from '../../../../src/shared/github/projects/project-identity'
import { filterGitHubProjectPickerProjects } from '../../../../src/shared/github/projects/project-picker-filter'
import { orderProjectViews } from '../../../../src/shared/github/projects/project-view-order'
import type { PickerOption } from '../../components/sheets/PickerModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { PROJECT_VIEW_DEFAULT_SORT } from '../task-list/mobile-tasks-options'
import type { ProjectBoardRepositories } from './use-project-board-repositories'
import type { ProjectBoardRows } from './use-project-board-rows'
import type { ProjectBoardState } from './use-project-board-state'

/** What the board's pickers and filter sheet offer: projects, views, fields and sort orders. */
export function useProjectBoardChoices(
  board: ProjectBoardState &
    Pick<ProjectBoardRepositories, 'activeGitHubProject'> &
    Pick<ProjectBoardRows, 'githubProjectAvailableSummaryFields' | 'githubProjectSummaryFields'>
) {
  const t = useMobileTranslation()
  const {
    activeGitHubProject,
    githubProjectAvailableSummaryFields,
    githubProjectPickerSearch,
    githubProjects,
    githubProjectSettings,
    githubProjectSortOverride,
    githubProjectSummaryFields,
    githubProjectTable,
    githubProjectViews,
    pendingGitHubProjectViewSelection
  } = board
  const githubProjectFields = githubProjectTable?.selectedView.fields ?? []
  const githubProjectViewSort = githubProjectTable?.selectedView.sortByFields?.[0] ?? null
  const githubProjectFieldsLabel =
    githubProjectAvailableSummaryFields.length > 0
      ? t('tasks.pickerProjection.selectedFields', '{{selected}}/{{total}} fields', {
          selected: githubProjectSummaryFields.length,
          total: githubProjectAvailableSummaryFields.length
        })
      : t('tasks.pickerProjection.fields', 'Fields')
  const githubProjectSortOptions = useMemo<PickerOption<string>[]>(
    () => [
      {
        value: PROJECT_VIEW_DEFAULT_SORT,
        label: t('tasks.pickerProjection.viewOrder', 'View order'),
        subtitle: githubProjectViewSort
          ? githubProjectViewSort.direction === 'DESC'
            ? t('tasks.pickerProjection.usesFieldDescending', 'Uses {{field}} desc', {
                field: githubProjectViewSort.field.name
              })
            : t('tasks.pickerProjection.usesFieldAscending', 'Uses {{field}} asc', {
                field: githubProjectViewSort.field.name
              })
          : t('tasks.pickerProjection.usesGitHubRankOrder', 'Uses GitHub rank order')
      },
      ...githubProjectFields.map((field) => {
        const active = githubProjectSortOverride?.fieldId === field.id
        return {
          value: field.id,
          label: field.name,
          subtitle: active
            ? githubProjectSortOverride.direction === 'DESC'
              ? t(
                  'tasks.pickerProjection.currentlyDescending',
                  'Currently desc · tap for ascending'
                )
              : t('tasks.pickerProjection.currentlyAscending', 'Currently asc · tap for descending')
            : t('tasks.pickerProjection.sortAscending', 'Sort ascending')
        }
      })
    ],
    [githubProjectFields, githubProjectSortOverride, githubProjectViewSort, t]
  )
  const githubProjectViewOptions = useMemo<PickerOption<string>[]>(() => {
    const viewProject = pendingGitHubProjectViewSelection?.project ?? activeGitHubProject
    const savedViewOrder = viewProject
      ? githubProjectSettings.viewOrderByProject?.[githubProjectKey(viewProject)]
      : undefined
    const orderedViews = orderProjectViews(
      pendingGitHubProjectViewSelection?.views ?? githubProjectViews,
      savedViewOrder
    )
    return orderedViews.map((view) => ({
      value: view.id,
      label: view.name,
      subtitle:
        view.layout === 'TABLE_LAYOUT'
          ? t('tasks.pickerProjection.viewNumber', 'View #{{number}}', { number: view.number })
          : t('tasks.pickerProjection.unsupportedLayout', 'Unsupported layout on mobile'),
      disabled: view.layout !== 'TABLE_LAYOUT'
    }))
  }, [
    activeGitHubProject,
    githubProjectSettings.viewOrderByProject,
    githubProjectViews,
    pendingGitHubProjectViewSelection,
    t
  ])
  const activeProjectLabel = githubProjectTable
    ? githubProjectTable.project.title
    : activeGitHubProject
      ? `${activeGitHubProject.owner} #${activeGitHubProject.number}`
      : t('tasks.providerViewProjection.chooseProject', 'Choose project')
  const selectedGitHubProjectViewUrl = githubProjectTable
    ? `${githubProjectTable.project.url}/views/${githubProjectTable.selectedView.number}`
    : null
  const githubProjectsByKey = useMemo(
    () => new Map(githubProjects.map((project) => [githubProjectKey(project), project])),
    [githubProjects]
  )
  const pinnedGitHubProjects = useMemo(
    () =>
      githubProjectSettings.pinned.map((project) => ({
        ...project,
        summary: githubProjectsByKey.get(githubProjectKey(project))
      })),
    [githubProjectSettings.pinned, githubProjectsByKey]
  )
  const recentGitHubProjects = useMemo(
    () =>
      githubProjectSettings.recent
        .filter(
          (recent) =>
            !githubProjectSettings.pinned.some(
              (pinned) => githubProjectKey(pinned) === githubProjectKey(recent)
            )
        )
        .map((project) => ({
          ...project,
          summary: githubProjectsByKey.get(githubProjectKey(project))
        })),
    [githubProjectSettings.pinned, githubProjectSettings.recent, githubProjectsByKey]
  )
  const browseGitHubProjects = useMemo(
    () =>
      filterGitHubProjectPickerProjects({
        projects: githubProjects,
        pinned: githubProjectSettings.pinned,
        recent: githubProjectSettings.recent,
        query: githubProjectPickerSearch
      }),
    [
      githubProjectPickerSearch,
      githubProjectSettings.pinned,
      githubProjectSettings.recent,
      githubProjects
    ]
  )

  return {
    githubProjectFieldsLabel,
    githubProjectSortOptions,
    githubProjectViewOptions,
    activeProjectLabel,
    selectedGitHubProjectViewUrl,
    pinnedGitHubProjects,
    recentGitHubProjects,
    browseGitHubProjects
  }
}
