import { useEffect, useMemo } from 'react'
import { searchJiraIssuesByKeyOrText } from '../../../../../shared/jira/jira-issue-input-search'
import { isBareJiraIssueNumber } from '../../../../../shared/jira/jira-search-input-jql'
import { restrictJiraQueryToProject } from '../../../../../shared/jira/jira-project-reference'
import { searchScopedTaskPageJiraIssues } from '../../task-page/jira/listing/task-page-jira-scoped-search'
import { RESULT_LIMIT } from '../name-field/smart-workspace-name-field-model'
import { useSourceSearchRecovery } from './use-source-search-recovery'
import type { useWorkItemSourceFoundation } from './use-work-item-source-foundation'

export function useSmartWorkspaceJiraSearch(
  foundation: ReturnType<typeof useWorkItemSourceFoundation>,
  jiraSearchQuery: string | null
) {
  const {
    jiraSourceContext,
    jiraConnectionStatus,
    jiraProject,
    jiraProjectInventory,
    searchJiraIssues,
    setJiraIssues,
    setJiraLoading
  } = foundation
  const needsKeyLookupProjects =
    !jiraProject && jiraSearchQuery !== null && isBareJiraIssueNumber(jiraSearchQuery)
  const waitingForProjects = needsKeyLookupProjects && jiraProjectInventory.loading
  const keyLookupProjects =
    needsKeyLookupProjects && !waitingForProjects ? jiraProjectInventory.projects : null
  const siteId =
    jiraProject?.siteId ??
    jiraConnectionStatus?.selectedSiteId ??
    jiraConnectionStatus?.activeSiteId ??
    null
  const scope = useMemo(
    () =>
      jiraSearchQuery && jiraSourceContext
        ? { jiraSearchQuery, jiraSourceContext, jiraProject, siteId }
        : null,
    [jiraSearchQuery, jiraSourceContext, jiraProject, siteId]
  )
  const {
    setFailed: setJiraFailed,
    revision: jiraRevision,
    failed,
    retry
  } = useSourceSearchRecovery(scope)
  useEffect(() => {
    if (!jiraSourceContext || !jiraSearchQuery) {
      setJiraIssues([])
      setJiraLoading(false)
      return
    }
    setJiraFailed(false)
    setJiraLoading(true)
    if (waitingForProjects) {
      return
    }
    let stale = false
    const controller = new AbortController()
    const search = (jql: string, searchSiteId = siteId) =>
      searchJiraIssues(
        jiraProject ? restrictJiraQueryToProject(jql, jiraProject) : jql,
        RESULT_LIMIT,
        {
          sourceContext: jiraSourceContext,
          siteId: searchSiteId,
          signal: controller.signal,
          force: jiraRevision > 0,
          rejectCredentialError: true
        }
      )
    const request = keyLookupProjects
      ? searchScopedTaskPageJiraIssues(
          jiraSearchQuery,
          search,
          'input',
          false,
          null,
          keyLookupProjects,
          siteId,
          RESULT_LIMIT
        ).then((result) => result.issues)
      : searchJiraIssuesByKeyOrText(
          jiraSearchQuery,
          search,
          jiraProject ? [jiraProject.key] : undefined
        )
    void request
      .then((issues) => {
        if (!stale) {
          setJiraIssues(issues)
        }
      })
      .catch(() => {
        if (!stale) {
          setJiraFailed(true)
          setJiraIssues([])
        }
      })
      .finally(() => {
        if (!stale) {
          setJiraLoading(false)
        }
      })
    return () => {
      stale = true
      controller.abort()
    }
  }, [
    siteId,
    jiraSearchQuery,
    jiraProject,
    jiraSourceContext,
    searchJiraIssues,
    setJiraIssues,
    setJiraLoading,
    setJiraFailed,
    jiraRevision,
    keyLookupProjects,
    waitingForProjects
  ])
  return { failed, retry }
}
