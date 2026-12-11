import { useAppStore } from '@/store'
import type { TaskPageLinearBoardModel } from '../../linear/issues/use-task-page-linear-board'
import { useMemo, useCallback } from 'react'
import { resolveTaskPageJiraIssues } from '@/components/task-page/jira/listing/task-page-jira-cache-selectors'
import {
  getSingleJiraProjectScope,
  getTaskPageJiraStatusOrderScopeKey
} from '@/components/task-page/jira/listing/task-page-jira-status-order'
import {
  ipcOrRuntimeTargetForHostId,
  runtimeTargetEnvironmentId
} from '@/runtime/rpc/targets/runtime-client-target'
import { useEnvironmentRuntimeContextKey } from '@/runtime/hosts/observations/provider-runtime-context'
import {
  buildJiraIssueWorkspaceAttachmentIndex,
  collectLinkedJiraIssueRefs,
  findJiraIssueWorkspaceAttachmentsInIndex
} from '@/lib/work-items/jira/jira-issue-workspace-attachment'
import { filterLinkedJiraIssues } from './task-page-jira-linked-issues'
import { sortJiraIssues } from './jira-issue-sorter'
import { useTaskPageJiraProjectScope } from '../filters/use-task-page-jira-project-scope'
export function useTaskPageJiraListProjection(model: TaskPageLinearBoardModel) {
  const {
    accountBackedTaskSourceHostId,
    jiraTaskSourceContext,
    jiraHasWorkspace,
    appliedJiraSearch,
    linearAttachmentWorkspaces,
    jiraStatus,
    selectedJiraSiteId,
    jiraTaskSourceScopeKey,
    jiraCacheSnapshot,
    jiraIssues,
    jiraProjectStatusOrder,
    jiraOrderBy,
    jiraOrderDirection,
    jiraPrioritiesBySite
  } = model
  const jiraProjectScope = useTaskPageJiraProjectScope(
    model.repos,
    model.selectedRepos,
    model.pageData.preselectedRepoId,
    accountBackedTaskSourceHostId,
    selectedJiraSiteId,
    model.availableJiraProjects,
    model.jiraProjectsLoading
  )
  const jiraIssueAttachmentIndex = useMemo(
    () => buildJiraIssueWorkspaceAttachmentIndex(linearAttachmentWorkspaces),
    [linearAttachmentWorkspaces]
  )
  const worktreeActivityStamps = useAppStore((state) => state.worktreeActivityStamps)
  const folderActivityStamps = useAppStore((state) => state.folderActivityStamps)
  const getJiraIssueWorkspaces = useCallback(
    (issue: Parameters<typeof findJiraIssueWorkspaceAttachmentsInIndex>[1]) =>
      findJiraIssueWorkspaceAttachmentsInIndex(
        jiraIssueAttachmentIndex,
        issue,
        { worktreeActivityStamps, folderActivityStamps },
        jiraTaskSourceContext
      ),
    [jiraIssueAttachmentIndex, jiraTaskSourceContext, worktreeActivityStamps, folderActivityStamps]
  )
  const linkedJiraIssueRefs = useMemo(
    () =>
      collectLinkedJiraIssueRefs(
        linearAttachmentWorkspaces,
        jiraStatus.sites ?? [],
        selectedJiraSiteId,
        jiraTaskSourceContext
      ),
    [linearAttachmentWorkspaces, jiraStatus.sites, selectedJiraSiteId, jiraTaskSourceContext]
  )
  const linkedJiraIssueRefsSignature = JSON.stringify(linkedJiraIssueRefs)
  const displayedJiraIssues = useMemo(
    () =>
      resolveTaskPageJiraIssues(
        jiraHasWorkspace ? filterLinkedJiraIssues(jiraIssues, appliedJiraSearch) : jiraIssues,
        jiraCacheSnapshot.issueCache,
        jiraCacheSnapshot.searchCache,
        { sourceContext: jiraTaskSourceContext }
      ),
    [
      jiraIssues,
      jiraHasWorkspace,
      appliedJiraSearch,
      jiraCacheSnapshot.issueCache,
      jiraCacheSnapshot.searchCache,
      jiraTaskSourceContext
    ]
  )
  const displayedJiraProjectScope = useMemo(
    () => getSingleJiraProjectScope(displayedJiraIssues),
    [displayedJiraIssues]
  )
  const statusOrderOwner = ipcOrRuntimeTargetForHostId(
    jiraTaskSourceContext?.hostId ?? accountBackedTaskSourceHostId
  )
  const statusOrderOwnerContextKey = useEnvironmentRuntimeContextKey(
    statusOrderOwner ? runtimeTargetEnvironmentId(statusOrderOwner) : null
  )
  const statusOrderRuntimeScopeKey = JSON.stringify([
    jiraTaskSourceScopeKey,
    statusOrderOwner ? statusOrderOwnerContextKey : null
  ])
  const displayedJiraStatusOrderScopeKey = displayedJiraProjectScope
    ? getTaskPageJiraStatusOrderScopeKey(statusOrderRuntimeScopeKey, displayedJiraProjectScope)
    : null
  const displayedJiraStatusOrder =
    jiraProjectStatusOrder && displayedJiraStatusOrderScopeKey === jiraProjectStatusOrder.scopeKey
      ? jiraProjectStatusOrder.order
      : null
  const sortedJiraIssues = useMemo(() => {
    return sortJiraIssues(
      displayedJiraIssues,
      jiraOrderBy,
      jiraOrderDirection,
      jiraPrioritiesBySite
    )
  }, [displayedJiraIssues, jiraOrderBy, jiraOrderDirection, jiraPrioritiesBySite])
  return Object.assign(model, {
    ...jiraProjectScope,
    displayedJiraIssues,
    displayedJiraProjectScope,
    displayedJiraStatusOrderScopeKey,
    displayedJiraStatusOrder,
    sortedJiraIssues,
    getJiraIssueWorkspaces,
    linkedJiraIssueRefs,
    linkedJiraIssueRefsSignature
  })
}
export type TaskPageJiraListProjectionModel = ReturnType<typeof useTaskPageJiraListProjection>
