import type { TaskPageGroups } from '../../task-page-groups'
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
import { getPairedWebClientEnvironmentId } from '@/app-shell/platform/paired-web-client-host'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { useTaskPageJiraProjectScope } from '../filters/use-task-page-jira-project-scope'
export function useTaskPageJiraListProjection(
  groups: Pick<
    TaskPageGroups,
    | 'taskPage'
    | 'repoCatalog'
    | 'providerStatus'
    | 'repoScope'
    | 'accountScope'
    | 'sourceHosts'
    | 'jiraDetail'
    | 'linearAttachments'
    | 'jiraSearch'
    | 'jiraView'
    | 'jiraLoad'
    | 'jiraProjectList'
  >
) {
  const { jiraStatus } = groups.providerStatus
  const { selectedJiraSiteId } = groups.accountScope
  const { accountBackedTaskSourceHostId, jiraTaskSourceContext, jiraTaskSourceScopeKey } =
    groups.sourceHosts
  const { jiraCacheSnapshot } = groups.jiraDetail
  const { linearAttachmentWorkspaces } = groups.linearAttachments
  const { jiraHasWorkspace, appliedJiraSearch } = groups.jiraSearch
  const { jiraProjectStatusOrder, jiraOrderBy, jiraOrderDirection, jiraPrioritiesBySite } =
    groups.jiraView
  const { jiraIssues } = groups.jiraLoad
  const jiraProjectScope = useTaskPageJiraProjectScope(
    groups.repoCatalog.repos,
    groups.repoScope.selectedRepos,
    groups.taskPage.pageData.preselectedRepoId,
    accountBackedTaskSourceHostId,
    selectedJiraSiteId,
    groups.jiraProjectList.availableJiraProjects,
    groups.jiraProjectList.jiraProjectsLoading
  )
  // Why: a paired web client's `local` Jira is its server's, and its workspaces carry that server's id.
  const pairedEnvironmentId =
    accountBackedTaskSourceHostId === LOCAL_EXECUTION_HOST_ID
      ? getPairedWebClientEnvironmentId({
          runtimeEnvironments: groups.repoCatalog.runtimeEnvironments
        })
      : null
  const jiraServingHostId = pairedEnvironmentId
    ? toRuntimeExecutionHostId(pairedEnvironmentId)
    : accountBackedTaskSourceHostId
  const jiraIssueAttachmentIndex = useMemo(
    () => buildJiraIssueWorkspaceAttachmentIndex(linearAttachmentWorkspaces),
    [linearAttachmentWorkspaces]
  )
  const getJiraIssueWorkspaces = useCallback(
    (issue: Parameters<typeof findJiraIssueWorkspaceAttachmentsInIndex>[1]) =>
      findJiraIssueWorkspaceAttachmentsInIndex(
        jiraIssueAttachmentIndex,
        issue,
        jiraTaskSourceContext,
        jiraServingHostId
      ),
    [jiraIssueAttachmentIndex, jiraTaskSourceContext, jiraServingHostId]
  )
  const linkedJiraIssueRefs = useMemo(
    () =>
      collectLinkedJiraIssueRefs(
        linearAttachmentWorkspaces,
        jiraStatus.sites ?? [],
        selectedJiraSiteId,
        jiraTaskSourceContext,
        jiraServingHostId
      ),
    [
      linearAttachmentWorkspaces,
      jiraStatus.sites,
      selectedJiraSiteId,
      jiraTaskSourceContext,
      jiraServingHostId
    ]
  )
  const linkedJiraIssueRefsSignature = useMemo(
    () => JSON.stringify(linkedJiraIssueRefs),
    [linkedJiraIssueRefs]
  )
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
  return {
    jiraProjectPick: { ...jiraProjectScope },
    jiraListing: {
      displayedJiraIssues,
      displayedJiraProjectScope,
      displayedJiraStatusOrder,
      sortedJiraIssues,
      getJiraIssueWorkspaces,
      linkedJiraIssueRefs,
      linkedJiraIssueRefsSignature
    }
  }
}
