import type { TaskPageGroups } from '../../task-page-groups'
import { linearIssueReadError } from '@/lib/work-items/linear/linear-read-error'
import { useState, useMemo } from 'react'
import { LINEAR_ISSUE_LIST_MAX } from '../../../../../../shared/linear/issue-read-limits'
import { useTranslate } from '@/i18n/use-translate'
import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import type { LinearTeam } from '../../../../../../shared/linear/workspace-types'
import {
  buildLinearTeamUrl,
  getLinearOrganizationUrlKeyFromIssueUrl
} from '../../../../../../shared/linear/links'
import {
  reconcileLinearTeamSelection,
  storedLinearTeamSelection
} from '@/components/task-page/linear/issues/task-page-linear-team-selection'

function linearTeamsFromIssues(issues: readonly LinearIssue[]): LinearTeam[] {
  const seen = new Set<string>()
  const teams: LinearTeam[] = []
  for (const issue of issues) {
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
}

export function useTaskPageLinearListSelection(
  groups: Pick<
    TaskPageGroups,
    | 'taskPage'
    | 'providerStatus'
    | 'linearIssueList'
    | 'linearProject'
    | 'linearCustomViews'
    | 'linearTeams'
  >
) {
  const t = useTranslate()
  const { settings } = groups.taskPage
  const { linearStatus } = groups.providerStatus
  const {
    linearIssues,
    linearIssueLimit,
    linearIssuePage,
    linearIssueLoadingTargetPage,
    linearIssuesHasMore,
    linearLoading,
    linearError,
    appliedLinearSearch
  } = groups.linearIssueList
  const {
    selectedLinearProject,
    linearProjectTab,
    linearProjectIssuesResult,
    linearProjectIssueLimit,
    linearProjectIssuePage,
    linearProjectIssueLoadingTargetPage,
    linearProjectIssuesLoading,
    linearProjectIssuesError
  } = groups.linearProject
  const {
    selectedLinearCustomView,
    linearCustomViewIssuesResult,
    linearCustomViewIssueLimit,
    linearCustomViewIssuePage,
    linearCustomViewIssueLoadingTargetPage,
    linearCustomViewContentsLoading,
    linearCustomViewContentsError
  } = groups.linearCustomViews
  const { availableTeams } = groups.linearTeams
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
    linearStatus.credentialError ??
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
  const linearIssueTeams = useMemo(
    () => linearTeamsFromIssues(displayedLinearIssues),
    [displayedLinearIssues]
  )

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
  return {
    linearTeamPicker: {
      defaultLinearTeamSelection,
      linearTeamSelection,
      setLinearTeamSelection,
      linearTeamOptions
    },
    activeLinearList: {
      activeLinearIssues,
      activeLinearIssueLoading,
      activeLinearIssueError,
      activeLinearIssueHasCollectionError,
      activeLinearIssueContextLabel,
      activeLinearIssuePage,
      activeLinearIssueLoadingTargetPage,
      activeLinearIssueCanRequestMore,
      activeLinearIssueLimit,
      displayedLinearIssues
    }
  }
}
