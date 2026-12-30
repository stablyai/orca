import type { TaskPageGroups } from './task-page-groups'
import { appStoreActions } from '@/store/actions'
import { useCallback } from 'react'
import type { LinearIssue } from '../../../../shared/linear/issue-types'
import type {
  LinearTeam,
  LinearWorkspaceSelection
} from '../../../../shared/linear/workspace-types'
import type { JiraIssue } from '../../../../shared/jira/jira-types'
import type { MatterIssue } from '#shared/matter/matter-types'
import {
  buildLinearWorkspaceSource,
  buildMatterWorkspaceSource
} from '#shared/new-workspace/workspace-source'
import { getLinearIssueWorkspaceName } from '../../../../shared/workspace/naming/workspace-name'
import { useAppStore } from '@/store'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { openLinearIssueWorkspaceOrStart } from '@/lib/work-items/linear/linear-issue-workspace-open'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { bindTaskPageJiraItemSourceContext } from './jira/task-page-jira-item-source-context'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import { shouldHideTaskPageListChrome } from './task-page-list-chrome-visibility'
import { getJiraIssueWorkspaceSeed } from './task-page-source-context'
import { findJiraIssueDefaultRepo } from '../../../../shared/jira/jira-project-reference'
import { getRepoWorkspaceCreationTargetHint } from '@/lib/workspace/creation/project-host-workspace-target'
export function useTaskPageComposerActions(
  groups: Pick<
    TaskPageGroups,
    | 'repoCatalog'
    | 'accountScope'
    | 'sourceState'
    | 'sourceHosts'
    | 'gitlabPage'
    | 'codeHostDetail'
    | 'jiraDetail'
    | 'linearDetail'
    | 'linearIssueList'
    | 'linearProjectList'
    | 'linearView'
    | 'linearProject'
    | 'linearRequests'
    | 'linearCustomViews'
    | 'linearTeams'
    | 'linearTeamPicker'
  >
) {
  const { selectedLinearWorkspaceId, jiraSites } = groups.accountScope
  const { taskSource } = groups.sourceState
  const { linearTaskSourceContext, jiraTaskSourceContext, matterTaskSourceContext } =
    groups.sourceHosts
  const { dialogWorkItem } = groups.codeHostDetail
  const { selectedJiraIssue } = groups.jiraDetail
  const { selectedLinearIssue, clearSelectedLinearIssue } = groups.linearDetail
  const { setLinearIssues, setLinearLoading, setLinearError } = groups.linearIssueList
  const { setLinearProjectsResult, setLinearProjectsError } = groups.linearProjectList
  const { linearMode, setLinearRefreshNonce } = groups.linearView
  const {
    selectedLinearProject,
    setSelectedLinearProject,
    setSelectedLinearProjectDetail,
    setLinearProjectDetailError,
    setLinearProjectTab,
    setLinearProjectIssuesResult
  } = groups.linearProject
  const { linearContextResumeAttemptedRef } = groups.linearRequests
  const {
    setLinearCustomViewsResult,
    setLinearCustomViewsError,
    selectedLinearCustomView,
    setSelectedLinearCustomView,
    setLinearProjectParentView,
    setLinearCustomViewIssuesResult,
    setLinearCustomViewProjectsResult,
    setLinearCustomViewContentsError
  } = groups.linearCustomViews
  const { setAvailableTeams, setLinearTeamRefreshNonce } = groups.linearTeams
  const { setLinearTeamSelection } = groups.linearTeamPicker
  const {
    setTaskResumeState,
    openModal,
    updateSettings,
    selectLinearWorkspace,
    listLinearTeams,
    checkLinearConnection
  } = appStoreActions
  // Linear string IDs need the provider-generic numeric placeholder 0.
  const openComposerForLinearItem = useCallback(
    (issue: LinearIssue): void => {
      const linkedWorkItem = buildLinearWorkspaceSource(issue)
      openModal('new-workspace-composer', {
        linkedWorkItem,
        taskSourceContext: linearTaskSourceContext,
        prefilledName: getLinearIssueWorkspaceName(issue),
        telemetrySource: 'sidebar'
      })
    },
    [linearTaskSourceContext, openModal]
  )
  const handleUseLinearItem = useCallback(
    (issue: LinearIssue): void => {
      // Open the prefilled dialog so name, agent and setup still receive user confirmation.
      useAppStore.getState().recordFeatureInteraction('linear-tasks')
      openComposerForLinearItem(issue)
    },
    [openComposerForLinearItem]
  )
  const handleOpenOrUseLinearItem = useCallback(
    (issue: LinearIssue): void => {
      if (openLinearIssueWorkspaceOrStart(issue, () => handleUseLinearItem(issue)) === 'opened') {
        useAppStore.getState().recordFeatureInteraction('linear-tasks')
      }
    },
    [handleUseLinearItem]
  )
  const handleLinearWorkspaceChange = useCallback(
    (workspaceId: LinearWorkspaceSelection): void => {
      clearSelectedLinearIssue()
      setSelectedLinearProject(null)
      setSelectedLinearProjectDetail(null)
      setSelectedLinearCustomView(null)
      setLinearProjectParentView(null)
      setLinearProjectTab('overview')
      setLinearProjectsResult({
        items: []
      })
      setLinearCustomViewsResult({
        items: []
      })
      setLinearProjectIssuesResult({
        items: []
      })
      setLinearCustomViewIssuesResult({
        items: []
      })
      setLinearCustomViewProjectsResult({
        items: []
      })
      setLinearProjectDetailError(null)
      setLinearProjectsError(null)
      setLinearCustomViewsError(null)
      setLinearCustomViewContentsError(null)
      setTaskResumeState({
        linearMode,
        linearContext: undefined
      })
      linearContextResumeAttemptedRef.current = false
      setLinearIssues([])
      setLinearError(null)
      setLinearLoading(true)
      void selectLinearWorkspace(workspaceId)
        .then(() => {
          setLinearTeamRefreshNonce((n) => n + 1)
        })
        .catch(() => {
          setLinearLoading(false)
          toast.error(
            translate('auto.components.TaskPage.d0d570b306', 'Failed to switch Linear workspace.')
          )
        })
    },
    [
      clearSelectedLinearIssue,
      linearMode,
      selectLinearWorkspace,
      setTaskResumeState,
      linearContextResumeAttemptedRef,
      setSelectedLinearProjectDetail,
      setLinearProjectTab,
      setLinearProjectsError,
      setLinearProjectsResult,
      setLinearCustomViewIssuesResult,
      setLinearCustomViewsError,
      setSelectedLinearProject,
      setSelectedLinearCustomView,
      setLinearTeamRefreshNonce,
      setLinearProjectParentView,
      setLinearProjectIssuesResult,
      setLinearCustomViewsResult,
      setLinearCustomViewProjectsResult,
      setLinearError,
      setLinearLoading,
      setLinearProjectDetailError,
      setLinearCustomViewContentsError,
      setLinearIssues
    ]
  )
  const handleLinearTeamSelectionChange = useCallback(
    (next: ReadonlySet<string>, persisted: string[] | null): void => {
      setLinearTeamSelection(new Set(next))
      void updateSettings({
        defaultLinearTeamSelection: persisted
      }).catch(() => {
        toast.error(
          translate('auto.components.TaskPage.3f594861a5', 'Failed to save team selection.')
        )
      })
    },
    [updateSettings, setLinearTeamSelection]
  )
  // The menu that starts this refresh also switches workspace, so a late reply can be for the old one.
  const showRefreshedTeams = useLatestHandler(
    (
      workspaceId: typeof selectedLinearWorkspaceId,
      sourceContext: typeof linearTaskSourceContext,
      teams: LinearTeam[]
    ) => {
      if (workspaceId === selectedLinearWorkspaceId && sourceContext === linearTaskSourceContext) {
        setAvailableTeams(teams)
      }
    }
  )
  const handleLinearScopeOpen = useCallback((): void => {
    void checkLinearConnection(true)
    void listLinearTeams(selectedLinearWorkspaceId, {
      force: true,
      sourceContext: linearTaskSourceContext
    })
      .then((teams) => {
        showRefreshedTeams(selectedLinearWorkspaceId, linearTaskSourceContext, teams)
      })
      .catch(() => {
        console.warn('[TaskPage] Failed to refresh Linear teams')
      })
  }, [
    checkLinearConnection,
    linearTaskSourceContext,
    listLinearTeams,
    selectedLinearWorkspaceId,
    showRefreshedTeams
  ])
  const handleLinearAccessConnected = useCallback((): void => {
    setLinearTeamRefreshNonce((n) => n + 1)
    setLinearRefreshNonce((n) => n + 1)
  }, [setLinearTeamRefreshNonce, setLinearRefreshNonce])
  const openComposerForJiraItem = useCallback(
    (issue: JiraIssue): void => {
      const taskSourceContext = bindTaskPageJiraItemSourceContext({
        issue,
        sites: jiraSites,
        sourceContext: jiraTaskSourceContext
      })
      if (!taskSourceContext) {
        // Why: composer drops Jira items without matching source context — refuse rather than create unlinked.
        toast.error(
          translate(
            'auto.components.TaskPage.jiraLinkSourceUnavailable',
            'Couldn’t link this Jira issue. Reconnect Jira or pick the matching site, then try again.'
          )
        )
        return
      }
      const linkedWorkItem: LinkedWorkItemSummary = {
        type: 'issue',
        provider: 'jira',
        number: 0,
        title: `${issue.key} ${issue.title}`,
        url: issue.url,
        jiraIdentifier: issue.key
      }
      const mappedRepo = findJiraIssueDefaultRepo(
        groups.repoCatalog.repos,
        issue,
        taskSourceContext.hostId
      )
      openModal('new-workspace-composer', {
        linkedWorkItem,
        taskSourceContext,
        initialRepoId: mappedRepo?.id,
        initialWorkspaceTarget: mappedRepo
          ? getRepoWorkspaceCreationTargetHint(mappedRepo, useAppStore.getState().projectHostSetups)
          : undefined,
        prefilledName: getJiraIssueWorkspaceSeed(issue),
        telemetrySource: 'sidebar'
      })
    },
    [jiraSites, jiraTaskSourceContext, groups.repoCatalog.repos, openModal]
  )
  const handleUseJiraItem = useCallback(
    (issue: JiraIssue): void => {
      useAppStore.getState().recordFeatureInteraction('jira-tasks')
      openComposerForJiraItem(issue)
    },
    [openComposerForJiraItem]
  )
  const handleUseMatterItem = useCallback(
    (issue: MatterIssue): void => {
      useAppStore.getState().recordFeatureInteraction('tasks')
      openModal('new-workspace-composer', {
        linkedWorkItem: buildMatterWorkspaceSource(issue),
        taskSourceContext: {
          ...(matterTaskSourceContext ?? {
            kind: 'task-source' as const,
            provider: 'matter' as const,
            projectId: issue.projectId ?? 'matter',
            hostId: 'local' as const
          }),
          providerIdentity: {
            provider: 'matter',
            projectId: issue.projectId ?? null,
            workspaceId: issue.workspaceId || null
          }
        },
        prefilledName: issue.title,
        telemetrySource: 'sidebar'
      })
    },
    [matterTaskSourceContext, openModal]
  )
  const taskPageListChromeHidden = shouldHideTaskPageListChrome({
    taskSource,
    hasGitHubDetail: Boolean(dialogWorkItem),
    hasJiraDetail: Boolean(selectedJiraIssue),
    hasLinearIssueDetail: Boolean(selectedLinearIssue),
    hasLinearProjectContext: Boolean(selectedLinearProject),
    hasLinearViewContext: Boolean(selectedLinearCustomView)
  })
  return {
    listChrome: { taskPageListChromeHidden },
    composerActions: {
      handleUseLinearItem,
      handleOpenOrUseLinearItem,
      handleLinearWorkspaceChange,
      handleLinearTeamSelectionChange,
      handleLinearScopeOpen,
      handleLinearAccessConnected,
      handleUseJiraItem,
      handleUseMatterItem
    }
  }
}
