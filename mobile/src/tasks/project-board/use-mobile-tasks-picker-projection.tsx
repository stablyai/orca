import type { DetailCommentRenderersModel } from '../item-detail/use-mobile-tasks-detail-comment-renderers'
import type { PickerOption } from '../../components/sheets/PickerModal'
import { View } from 'react-native'
import { useMemo } from 'react'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import { orderGitHubTasks, orderGitHubTasksByRepo } from '../task-list/github-task-order'
import {
  forYouSections,
  groupByProject,
  itemEntries,
  mergeWithGitHub,
  otherSourceItems,
  projectEntries,
  sectionEntries
} from '../task-list/task-entries'
import type { GitHubRepoSources, RepoSummary } from '../mobile-tasks-provider-detail-types'
import { PROJECT_VIEW_DEFAULT_SORT, sortOptions } from '../task-list/mobile-tasks-options'
import type { TaskItem, TaskListEntry } from '../mobile-tasks-project-workspace-types'
import {
  getRepoBadgeColor,
  getTaskRepoDetail,
  taskProject
} from '../repositories/mobile-tasks-repository-presentation'
import {
  hasGitHubIssueSourceChoice,
  issueSourceSlug
} from '../item-detail/mobile-tasks-reviewer-linear'
import { stylesSheet } from '../mobile-tasks-legacy-styles'
import { PROVIDER_LABELS } from '../task-list/mobile-task-view-options'
import { jiraSiteLabel } from '../providers/jira/jira-mobile-connection'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { getTaskRepoProjectKey } from '../../../../src/shared/work-items/task-repo-selection'
import { useThemedStyles } from '../../theme/themed-styles'

function sourceCountLabel(count: number, t: Translate): string {
  return count === 1
    ? t('tasks.pickerProjection.sources_one', '{{count}} source', { count })
    : t('tasks.pickerProjection.sources_other', '{{count}} sources', { count })
}

function repoCountLabel(count: number, t: Translate): string {
  return count === 1
    ? t('tasks.pickerProjection.repos_one', '{{count}} repo', { count })
    : t('tasks.pickerProjection.repos_other', '{{count}} repos', { count })
}

export function useMobileTasksPickerProjection(model: DetailCommentRenderersModel) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const colorScheme = useMobileColorScheme()
  const {
    createRepoId,
    createSource,
    createTeamId,
    githubProjectAvailableSummaryFields,
    githubProjectSortOverride,
    githubProjectSummaryFields,
    githubProjectTable,
    githubProjectViews,
    githubRepoSources,
    hostedRepos,
    items,
    jiraConnection,
    linearTeams,
    pendingGitHubProjectViewSelection,
    provider,
    githubHasMorePages,
    githubPages,
    githubPerRepoLimit,
    reposById,
    selectedHostedRepos,
    effectiveRepoIds,
    repoHostLabels,
    searchText,
    shownSources,
    streamRows,
    taskSort,
    taskState,
    tasksView,
    workspaceRepos
  } = model
  const createTargetOptions = useMemo<PickerOption<string>[]>(
    () =>
      createSource !== 'linear'
        ? hostedRepos.map((repo) => ({
            value: repo.id,
            label: repo.displayName,
            subtitle: getTaskRepoDetail(repo, repoHostLabels),
            renderIcon: () => (
              <View style={[styles.pickerRepoDot, { backgroundColor: getRepoBadgeColor(repo) }]} />
            )
          }))
        : linearTeams.map((team) => ({
            value: team.id,
            label: team.name,
            subtitle: team.workspaceName
          })),
    [createSource, hostedRepos, linearTeams, repoHostLabels, styles]
  )
  const selectedCreateRepo =
    createSource !== 'linear'
      ? (hostedRepos.find((repo) => repo.id === createRepoId) ?? hostedRepos[0] ?? null)
      : null
  const selectedCreateTeam =
    createSource !== 'linear'
      ? null
      : (linearTeams.find((team) => team.id === createTeamId) ?? linearTeams[0] ?? null)
  const selectedCreateTarget = selectedCreateRepo ?? selectedCreateTeam
  const selectedCreateTargetLabel =
    selectedCreateRepo?.displayName ??
    selectedCreateTeam?.name ??
    t('tasks.pickerProjection.selectTarget', 'Select target')
  const providerLabel = PROVIDER_LABELS[provider]
  // Jira issues are filed on its site.
  const createSources = shownSources.filter((source) => source !== 'jira')
  const jiraSiteOptions = useMemo<PickerOption<string>[]>(
    () => [
      { value: 'all', label: t('tasks.pickerProjection.allSites', 'All sites') },
      ...jiraConnection.sites.map((site) => ({
        value: site.id,
        label: jiraSiteLabel(site),
        subtitle: site.siteUrl
      }))
    ],
    [jiraConnection.sites, t]
  )
  // The list read one twin per project; another host's twin of it has the same remotes.
  const createRepoReadTwin =
    selectedCreateRepo &&
    selectedHostedRepos.find(
      (repo) => getTaskRepoProjectKey(repo) === getTaskRepoProjectKey(selectedCreateRepo)
    )
  const selectedCreateGitHubSources =
    createSource === 'github' && selectedCreateRepo
      ? (githubRepoSources[selectedCreateRepo.id] ??
        (createRepoReadTwin ? githubRepoSources[createRepoReadTwin.id] : undefined))
      : undefined
  const selectedCreateIssuePreference =
    selectedCreateRepo?.issueSourcePreference === 'origin' ||
    selectedCreateRepo?.issueSourcePreference === 'upstream'
      ? selectedCreateRepo.issueSourcePreference
      : 'upstream'
  const githubIssueSourceRows = useMemo(
    () =>
      selectedHostedRepos
        .map((repo) => ({ repo, sources: githubRepoSources[repo.id] }))
        .filter((entry): entry is { repo: RepoSummary; sources: GitHubRepoSources } =>
          hasGitHubIssueSourceChoice(entry.sources)
        ),
    [githubRepoSources, selectedHostedRepos]
  )
  const githubIssueSourceLabel =
    githubIssueSourceRows.length === 1
      ? issueSourceSlug(
          t,
          githubIssueSourceRows[0]!.repo.issueSourcePreference === 'origin'
            ? githubIssueSourceRows[0]!.sources.prs
            : githubIssueSourceRows[0]!.sources.upstreamCandidate
        )
      : sourceCountLabel(githubIssueSourceRows.length, t)
  const repoPickerLabel =
    // Count what was ticked: reads drop a ticked twin, but the picker still shows it.
    effectiveRepoIds.size === 0 || effectiveRepoIds.size === hostedRepos.length
      ? t('tasks.pickerProjection.allRepos', 'All repos')
      : effectiveRepoIds.size === 1 && selectedHostedRepos[0]
        ? selectedHostedRepos[0].displayName
        : repoCountLabel(effectiveRepoIds.size, t)
  const workspaceRepoOptions = useMemo<PickerOption<string>[]>(
    () =>
      workspaceRepos.map((repo) => ({
        value: repo.id,
        label: repo.displayName,
        subtitle: getTaskRepoDetail(repo, repoHostLabels),
        renderIcon: () => (
          <View style={[styles.pickerRepoDot, { backgroundColor: getRepoBadgeColor(repo) }]} />
        )
      })),
    [repoHostLabels, workspaceRepos, styles]
  )
  const displayedEntries = useMemo<TaskListEntry[]>(() => {
    if (tasksView === 'board') {
      return []
    }
    if (tasksView === 'for-you') {
      const rows = forYouSections(streamRows, searchText)
      return [
        ...sectionEntries(
          'review',
          t('tasks.providerItemList.needsYourReview', 'Needs your review'),
          rows.review
        ),
        ...sectionEntries(
          'mine',
          t('tasks.providerItemList.yourPullRequests', 'Your pull requests'),
          rows.mine
        ),
        ...sectionEntries(
          'assigned',
          t('tasks.providerItemList.assignedToYou', 'Assigned to you'),
          rows.assigned
        )
      ]
    }
    const githubItems = items.filter((item) => item.provider === 'github')
    const others = otherSourceItems(streamRows, tasksView, taskState)
    if (taskSort === 'repository') {
      const project = (item: TaskItem) => {
        const meta = taskProject(item, reposById)
        // Site-qualify Jira project ids because separate Jira sites reuse numeric ids (e.g. 10000).
        return item.provider === 'jira' && item.source.siteId
          ? { key: `${item.source.siteId}:${meta.key}`, label: meta.label }
          : meta
      }
      const collator = new Intl.Collator(undefined, { sensitivity: 'base' })
      const buckets = new Map<string, { meta: { key: string; label: string }; rows: TaskItem[] }>()
      const addRows = (rows: readonly TaskItem[]) => {
        for (const item of rows) {
          const meta = project(item)
          const bucket = buckets.get(meta.key)
          if (bucket) {
            bucket.rows.push(item)
          } else {
            buckets.set(meta.key, { meta, rows: [item] })
          }
        }
      }
      for (const repoRows of orderGitHubTasksByRepo(githubItems)) {
        addRows(repoRows)
      }
      // Reuse groupByProject's newest-first ordering; buckets sort by project once below.
      addRows(groupByProject(others, () => 0))
      const sorted = [...buckets.values()]
        .sort(
          (left, right) =>
            collator.compare(left.meta.label, right.meta.label) ||
            (left.meta.key < right.meta.key ? -1 : left.meta.key > right.meta.key ? 1 : 0)
        )
        .flatMap(({ rows }) => rows)
      return projectEntries(sorted, project)
    }
    const github = orderGitHubTasks(githubItems, {
      lastPage: githubPages.at(-1) ?? [],
      perRepoLimit: githubPerRepoLimit,
      more: githubHasMorePages
    })
    return itemEntries(mergeWithGitHub(github, others, githubHasMorePages))
  }, [
    githubHasMorePages,
    githubPages,
    githubPerRepoLimit,
    items,
    reposById,
    searchText,
    streamRows,
    t,
    taskSort,
    taskState,
    tasksView
  ])
  const sortLabel =
    sortOptions(t).find((option) => option.value === taskSort)?.label ??
    t('tasks.options.newest', 'Newest')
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
  const githubProjectViewOptions = useMemo<PickerOption<string>[]>(
    () =>
      (pendingGitHubProjectViewSelection?.views ?? githubProjectViews).map((view) => ({
        value: view.id,
        label: view.name,
        subtitle:
          view.layout === 'TABLE_LAYOUT'
            ? t('tasks.pickerProjection.viewNumber', 'View #{{number}}', { number: view.number })
            : t('tasks.pickerProjection.unsupportedLayout', 'Unsupported layout on mobile'),
        disabled: view.layout !== 'TABLE_LAYOUT'
      })),
    [githubProjectViews, pendingGitHubProjectViewSelection, t]
  )
  return {
    ...model,
    colorScheme,
    createTargetOptions,
    selectedCreateTarget,
    selectedCreateTargetLabel,
    jiraSiteOptions,
    providerLabel,
    createSources,
    selectedCreateRepo,
    selectedCreateGitHubSources,
    selectedCreateIssuePreference,
    githubIssueSourceRows,
    githubIssueSourceLabel,
    repoPickerLabel,
    workspaceRepoOptions,
    displayedEntries,
    sortLabel,
    githubProjectFields,
    githubProjectViewSort,
    githubProjectFieldsLabel,
    githubProjectSortOptions,
    githubProjectViewOptions
  }
}

export type PickerProjectionModel = ReturnType<typeof useMobileTasksPickerProjection>
