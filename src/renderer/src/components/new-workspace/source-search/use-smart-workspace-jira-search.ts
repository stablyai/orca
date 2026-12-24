import { useEffect, useMemo } from 'react'
import { searchJiraIssuesByKeyOrText } from '../../../../../shared/jira/jira-issue-input-search'
import { restrictJiraQueryToProject } from '../../../../../shared/jira/jira-project-reference'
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
    searchJiraIssues,
    setJiraIssues,
    setJiraLoading
  } = foundation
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
    let stale = false
    const controller = new AbortController()
    setJiraFailed(false)
    setJiraLoading(true)
    void searchJiraIssuesByKeyOrText(
      jiraSearchQuery,
      (jql) =>
        searchJiraIssues(
          jiraProject ? restrictJiraQueryToProject(jql, jiraProject) : jql,
          RESULT_LIMIT,
          {
            sourceContext: jiraSourceContext,
            siteId,
            signal: controller.signal,
            force: jiraRevision > 0,
            rejectCredentialError: true
          }
        ),
      jiraProject ? [jiraProject.key] : undefined
    )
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
    jiraRevision
  ])
  return { failed, retry }
}
