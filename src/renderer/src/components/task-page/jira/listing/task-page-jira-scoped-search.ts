import { isRuntimeProviderSearchQueryWithinLimit } from '@/runtime/issue-search/runtime-provider-search-bounds'
import type { JiraIssue, JiraProject } from '../../../../../../shared/jira/jira-types'
import { withCurrentSprintClause } from '../../../../../../shared/jira/jira-jql-predicate'
import {
  restrictJiraQueryToProject,
  type JiraProjectReference
} from '../../../../../../shared/jira/jira-project-reference'
import { buildJiraIssueKeyJql } from '../../../../../../shared/jira/jira-search-input-jql'
import {
  searchJiraIssuesByInput,
  type JiraInputSearchResult
} from '../../../../../../shared/jira/jira-issue-input-search'

/**
 * Searches within the sprint and project scope. A bare number is also looked up as a key in the
 * selected project, or else in each of `projects`.
 */
export function searchScopedTaskPageJiraIssues(
  query: string,
  search: (jql: string) => Promise<JiraIssue[]>,
  mode: 'input' | 'jql',
  currentSprint: boolean,
  projectFilter: JiraProjectReference | null,
  projects: readonly JiraProject[] | null
): Promise<JiraInputSearchResult> {
  const scopeJql = (jql: string) => {
    const sprintJql = currentSprint ? withCurrentSprintClause(jql) : jql
    return projectFilter ? restrictJiraQueryToProject(sprintJql, projectFilter) : sprintJql
  }
  const projectKeys = projectFilter
    ? [projectFilter.key]
    : (projects ?? []).map((project) => project.key)
  const keyJql = buildJiraIssueKeyJql(query, projectKeys)
  // Why: an oversized key lookup would fail the whole search, so search the text alone.
  const keyLookupFits = !keyJql || isRuntimeProviderSearchQueryWithinLimit(scopeJql(keyJql))
  return searchJiraIssuesByInput(
    query,
    (jql) => search(scopeJql(jql)),
    mode,
    keyLookupFits ? projectKeys : []
  )
}
