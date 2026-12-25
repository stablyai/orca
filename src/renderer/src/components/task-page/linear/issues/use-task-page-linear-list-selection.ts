import { linearIssueReadError } from '@/lib/work-items/linear/linear-read-error'
import { taskProviderErrorText } from '@/lib/work-items/task-provider-error-copy'
import type { TaskPageProviderMetadataModel } from '../../use-task-page-provider-metadata'
import { useState, useMemo } from 'react'
import { LINEAR_ISSUE_LIST_MAX } from '../../../../../../shared/linear/issue-read-limits'
import { useTranslate } from '@/i18n/use-translate'
import type { LinearTeam } from '../../../../../../shared/linear/workspace-types'
import {
  buildLinearTeamUrl,
  getLinearOrganizationUrlKeyFromIssueUrl
} from '../../../../../../shared/linear/links'
import {
  reconcileLinearTeamSelection,
  storedLinearTeamSelection
} from '@/components/task-page/linear/issues/task-page-linear-team-selection'
import { useTaskPageLinearFilterSelection } from './use-task-page-linear-filter-selection'
export type TaskPageLinearListSelectionPreludeModel = ReturnType<
  typeof useTaskPageLinearListSelectionPrelude
>
export function useTaskPageLinearListSelectionPrelude(model: TaskPageProviderMetadataModel) {
  const t = useTranslate()
  const {
    settings,
    linearStatus,
    linearIssues,
    linearIssueLimit,
    linearIssuePage,
    linearIssueLoadingTargetPage,
    linearIssuesHasMore,
    linearLoading,
    linearError,
    appliedLinearSearch,
    selectedLinearProject,
    linearProjectTab,
    linearProjectIssuesResult,
    linearProjectIssueLimit,
    linearProjectIssuePage,
    linearProjectIssueLoadingTargetPage,
    linearProjectIssuesLoading,
    linearProjectIssuesError,
    selectedLinearCustomView,
    linearCustomViewIssuesResult,
    linearCustomViewIssueLimit,
    linearCustomViewIssuePage,
    linearCustomViewIssueLoadingTargetPage,
    linearCustomViewContentsLoading,
    linearCustomViewContentsError,
    availableTeams
  } = model
  // Memoize normalized selection because its render-time reconcile would otherwise rerun on every render.
  const rawLinearTeamSelection = settings?.defaultLinearTeamSelection
  const defaultLinearTeamSelection = useMemo(
    () => storedLinearTeamSelection(rawLinearTeamSelection),
    [rawLinearTeamSelection]
  )
  const [linearTeamSelection, setLinearTeamSelection] = useState<ReadonlySet<string>>(() => {
    if (!defaultLinearTeamSelection) {
      return new Set<string>()
    }
    return new Set(defaultLinearTeamSelection)
  })
  const activeLinearIssues =
    selectedLinearProject && linearProjectTab === 'issues'
      ? linearProjectIssuesResult.items
      : selectedLinearCustomView?.model === 'issue'
        ? linearCustomViewIssuesResult.items
        : linearIssues
  const activeLinearIssueLoading =
    selectedLinearProject && linearProjectTab === 'issues'
      ? linearProjectIssuesLoading
      : selectedLinearCustomView?.model === 'issue'
        ? linearCustomViewContentsLoading
        : linearLoading
  const activeLinearIssueError =
    (linearStatus.credentialError
      ? taskProviderErrorText(linearStatus.credentialError, undefined, t)
      : null) ??
    (selectedLinearProject && linearProjectTab === 'issues'
      ? (linearProjectIssuesError ??
        (linearProjectIssuesResult.errors?.length
          ? linearIssueReadError(linearProjectIssuesResult.errors[0].message, t)
          : null))
      : selectedLinearCustomView?.model === 'issue'
        ? (linearCustomViewContentsError ??
          (linearCustomViewIssuesResult.errors?.length
            ? linearIssueReadError(linearCustomViewIssuesResult.errors[0].message, t)
            : null))
        : linearError)
  const activeLinearIssueCollectionErrors =
    selectedLinearProject && linearProjectTab === 'issues'
      ? linearProjectIssuesResult.errors
      : selectedLinearCustomView?.model === 'issue'
        ? linearCustomViewIssuesResult.errors
        : undefined
  const activeLinearIssueHasCollectionError = (activeLinearIssueCollectionErrors?.length ?? 0) > 0
  const activeLinearIssueContextLabel = selectedLinearProject
    ? t('auto.components.TaskPage.linearProjectContext', 'Project: {{name}}', {
        name: selectedLinearProject.name
      })
    : selectedLinearCustomView?.model === 'issue'
      ? t('auto.components.TaskPage.linearViewContext', 'View: {{name}}', {
          name: selectedLinearCustomView.name
        })
      : null
  const canLoadMorePlainLinearIssues =
    !activeLinearIssueContextLabel &&
    appliedLinearSearch.trim().length === 0 &&
    linearIssuesHasMore &&
    linearIssueLimit < LINEAR_ISSUE_LIST_MAX
  const canLoadMoreLinearProjectIssues =
    selectedLinearProject !== null &&
    linearProjectTab === 'issues' &&
    Boolean(linearProjectIssuesResult.hasMore) &&
    linearProjectIssueLimit < LINEAR_ISSUE_LIST_MAX
  const canLoadMoreLinearCustomViewIssues =
    selectedLinearCustomView?.model === 'issue' &&
    Boolean(linearCustomViewIssuesResult.hasMore) &&
    linearCustomViewIssueLimit < LINEAR_ISSUE_LIST_MAX
  const activeLinearIssuePage =
    selectedLinearProject && linearProjectTab === 'issues'
      ? linearProjectIssuePage
      : selectedLinearCustomView?.model === 'issue'
        ? linearCustomViewIssuePage
        : linearIssuePage
  const activeLinearIssueLoadingTargetPage =
    selectedLinearProject && linearProjectTab === 'issues'
      ? linearProjectIssueLoadingTargetPage
      : selectedLinearCustomView?.model === 'issue'
        ? linearCustomViewIssueLoadingTargetPage
        : linearIssueLoadingTargetPage
  const activeLinearIssueCanLoadMore =
    selectedLinearProject && linearProjectTab === 'issues'
      ? canLoadMoreLinearProjectIssues
      : selectedLinearCustomView?.model === 'issue'
        ? canLoadMoreLinearCustomViewIssues
        : canLoadMorePlainLinearIssues
  const activeLinearIssueCanRequestMore =
    activeLinearIssueCanLoadMore && !activeLinearIssueHasCollectionError
  const activeLinearIssueLimit =
    selectedLinearProject && linearProjectTab === 'issues'
      ? linearProjectIssueLimit
      : selectedLinearCustomView?.model === 'issue'
        ? linearCustomViewIssueLimit
        : linearIssueLimit
  const displayedLinearIssues = activeLinearIssues
  const linearIssueTeams = useMemo(() => {
    const seen = new Set<string>()
    const teams: LinearTeam[] = []
    for (const issue of displayedLinearIssues) {
      if (!issue.team.id || seen.has(issue.team.id)) {
        continue
      }
      seen.add(issue.team.id)
      teams.push({
        id: issue.team.id,
        workspaceId: issue.workspaceId,
        workspaceName: issue.workspaceName,
        name: issue.team.name,
        key: issue.team.key,
        url:
          buildLinearTeamUrl({
            organizationUrlKey: getLinearOrganizationUrlKeyFromIssueUrl(issue.url),
            teamKey: issue.team.key
          }) ?? undefined
      })
    }
    return teams.sort((a, b) => a.name.localeCompare(b.name))
  }, [displayedLinearIssues])

  // Why: the full team fetch is async and briefly empty; keep the selector usable from issue metadata until the list lands.
  const linearTeamOptions = useMemo(() => {
    if (availableTeams.length === 0) {
      return linearIssueTeams
    }
    const issueTeamById = new Map(linearIssueTeams.map((team) => [team.id, team]))
    return availableTeams.map((team) => {
      if (team.url) {
        return team
      }
      return {
        ...team,
        url: issueTeamById.get(team.id)?.url
      }
    })
  }, [availableTeams, linearIssueTeams])

  // Why: team IDs belong to one workspace, so a workspace switch must not leave the list filtered by stale team IDs.
  // Reconcile during render, keyed on team ids: options are rebuilt every render while an issue target change is pending.
  const linearTeamOptionIds = useMemo(
    () => linearTeamOptions.map((team) => team.id).join('\n'),
    [linearTeamOptions]
  )
  const [reconciledTeamInputs, setReconciledTeamInputs] = useState<{
    teamIds: string
    selection: string[] | null
  } | null>(null)
  if (
    linearTeamOptions.length > 0 &&
    (reconciledTeamInputs?.teamIds !== linearTeamOptionIds ||
      reconciledTeamInputs.selection !== defaultLinearTeamSelection)
  ) {
    setReconciledTeamInputs({ teamIds: linearTeamOptionIds, selection: defaultLinearTeamSelection })
    setLinearTeamSelection(
      reconcileLinearTeamSelection(linearTeamOptions, defaultLinearTeamSelection)
    )
  }
  const nextModel = model as typeof model & {
    defaultLinearTeamSelection: typeof defaultLinearTeamSelection
    linearTeamSelection: typeof linearTeamSelection
    setLinearTeamSelection: typeof setLinearTeamSelection
    activeLinearIssues: typeof activeLinearIssues
    activeLinearIssueLoading: typeof activeLinearIssueLoading
    activeLinearIssueError: typeof activeLinearIssueError
    activeLinearIssueCollectionErrors: typeof activeLinearIssueCollectionErrors
    activeLinearIssueHasCollectionError: typeof activeLinearIssueHasCollectionError
    activeLinearIssueContextLabel: typeof activeLinearIssueContextLabel
    canLoadMorePlainLinearIssues: typeof canLoadMorePlainLinearIssues
    canLoadMoreLinearProjectIssues: typeof canLoadMoreLinearProjectIssues
    canLoadMoreLinearCustomViewIssues: typeof canLoadMoreLinearCustomViewIssues
    activeLinearIssuePage: typeof activeLinearIssuePage
    activeLinearIssueLoadingTargetPage: typeof activeLinearIssueLoadingTargetPage
    activeLinearIssueCanLoadMore: typeof activeLinearIssueCanLoadMore
    activeLinearIssueCanRequestMore: typeof activeLinearIssueCanRequestMore
    activeLinearIssueLimit: typeof activeLinearIssueLimit
    displayedLinearIssues: typeof displayedLinearIssues
    linearIssueTeams: typeof linearIssueTeams
    linearTeamOptions: typeof linearTeamOptions
  }
  nextModel.defaultLinearTeamSelection = defaultLinearTeamSelection
  nextModel.linearTeamSelection = linearTeamSelection
  nextModel.setLinearTeamSelection = setLinearTeamSelection
  nextModel.activeLinearIssues = activeLinearIssues
  nextModel.activeLinearIssueLoading = activeLinearIssueLoading
  nextModel.activeLinearIssueError = activeLinearIssueError
  nextModel.activeLinearIssueCollectionErrors = activeLinearIssueCollectionErrors
  nextModel.activeLinearIssueHasCollectionError = activeLinearIssueHasCollectionError
  nextModel.activeLinearIssueContextLabel = activeLinearIssueContextLabel
  nextModel.canLoadMorePlainLinearIssues = canLoadMorePlainLinearIssues
  nextModel.canLoadMoreLinearProjectIssues = canLoadMoreLinearProjectIssues
  nextModel.canLoadMoreLinearCustomViewIssues = canLoadMoreLinearCustomViewIssues
  nextModel.activeLinearIssuePage = activeLinearIssuePage
  nextModel.activeLinearIssueLoadingTargetPage = activeLinearIssueLoadingTargetPage
  nextModel.activeLinearIssueCanLoadMore = activeLinearIssueCanLoadMore
  nextModel.activeLinearIssueCanRequestMore = activeLinearIssueCanRequestMore
  nextModel.activeLinearIssueLimit = activeLinearIssueLimit
  nextModel.displayedLinearIssues = displayedLinearIssues
  nextModel.linearIssueTeams = linearIssueTeams
  nextModel.linearTeamOptions = linearTeamOptions
  return nextModel
}
export function useTaskPageLinearListSelection(model: TaskPageProviderMetadataModel) {
  const preludeModel = useTaskPageLinearListSelectionPrelude(model)
  return useTaskPageLinearFilterSelection(preludeModel)
}
export type TaskPageLinearListSelectionModel = ReturnType<typeof useTaskPageLinearListSelection>
