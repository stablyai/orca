import { useEffect } from 'react'
import { searchJiraIssuesByKeyOrText } from '../../../../../shared/jira/jira-issue-input-search'
import { isBareJiraIssueNumber } from '../../../../../shared/jira/jira-search-input-jql'
import { restrictJiraQueryToProject } from '../../../../../shared/jira/jira-project-reference'
import { searchScopedTaskPageJiraIssues } from '../../task-page/jira/listing/task-page-jira-scoped-search'
import { RESULT_LIMIT } from '../name-field/smart-workspace-name-field-model'
import type { useWorkItemSourceFoundation } from './use-work-item-source-foundation'

export function useSmartWorkspaceJiraSearch({
  foundation,
  shouldQueryJira,
  jiraSearchQuery
}: {
  foundation: ReturnType<typeof useWorkItemSourceFoundation>
  shouldQueryJira: boolean
  jiraSearchQuery: string | null
}): void {
  const {
    jiraSourceContext,
    jiraConnectionStatus,
    jiraProject,
    jiraProjectInventory,
    searchJiraIssues,
    setJiraIssues,
    setJiraLoading
  } = foundation
  const jiraKeyLookupProjects =
    !jiraProject && jiraSearchQuery && isBareJiraIssueNumber(jiraSearchQuery)
      ? jiraProjectInventory.projects
      : null
  const waitingForJiraProjects = jiraKeyLookupProjects !== null && jiraProjectInventory.loading

  useEffect(() => {
    if (!shouldQueryJira || !jiraSourceContext || !jiraSearchQuery) {
      setJiraIssues([])
      setJiraLoading(false)
      return
    }
    setJiraLoading(true)
    if (waitingForJiraProjects) {
      return
    }
    let stale = false
    const controller = new AbortController()
    const siteId =
      jiraProject?.siteId ??
      jiraConnectionStatus?.selectedSiteId ??
      jiraConnectionStatus?.activeSiteId ??
      null
    const search = (jql: string, searchSiteId?: string) =>
      searchJiraIssues(
        jiraProject ? restrictJiraQueryToProject(jql, jiraProject) : jql,
        RESULT_LIMIT,
        {
          sourceContext: jiraSourceContext,
          siteId: searchSiteId ?? siteId,
          signal: controller.signal
        }
      )
    const request = jiraKeyLookupProjects
      ? searchScopedTaskPageJiraIssues(
          jiraSearchQuery,
          search,
          'input',
          false,
          null,
          jiraKeyLookupProjects,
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
    jiraConnectionStatus?.activeSiteId,
    jiraConnectionStatus?.selectedSiteId,
    jiraSearchQuery,
    jiraProject,
    jiraKeyLookupProjects,
    waitingForJiraProjects,
    jiraSourceContext,
    searchJiraIssues,
    setJiraIssues,
    setJiraLoading,
    shouldQueryJira
  ])
}
