import { isRuntimeProviderSearchQueryWithinLimit } from '@/runtime/issue-search/runtime-provider-search-bounds'
import type { JiraIssue, JiraProject } from '../../../../../../shared/jira/jira-types'
import { withCurrentSprintClause } from '../../../../../../shared/jira/jira-jql-predicate'
import {
  restrictJiraQueryToProject,
  type JiraProjectReference
} from '../../../../../../shared/jira/jira-project-reference'
import { sortByUpdatedAtDescending } from '../../../../../../shared/collections/updated-at-order'
import {
  buildJiraIssueKeysJql,
  isBareJiraIssueNumber,
  listJiraIssueKeyCandidates
} from '../../../../../../shared/jira/jira-search-input-jql'
import {
  includeJiraTextMatches,
  searchJiraIssueKeys,
  searchJiraIssuesByInput,
  type JiraInputSearchResult
} from '../../../../../../shared/jira/jira-issue-input-search'

async function searchBoundedJiraKeys(
  keys: string[],
  scopeJql: (jql: string) => string,
  search: (jql: string) => Promise<JiraIssue[]>,
  limit: number
): Promise<JiraIssue[]> {
  if (keys.length === 0) {
    return []
  }
  if (isRuntimeProviderSearchQueryWithinLimit(scopeJql(buildJiraIssueKeysJql(keys)))) {
    return searchJiraIssueKeys(keys, (jql) => search(scopeJql(jql)))
  }
  if (keys.length === 1) {
    return []
  }
  const middle = Math.floor(keys.length / 2)
  // Keep one request at a time per site when a scoped query needs splitting.
  const first = await searchBoundedJiraKeys(keys.slice(0, middle), scopeJql, search, limit)
  const second = await searchBoundedJiraKeys(keys.slice(middle), scopeJql, search, limit)
  return sortByUpdatedAtDescending([...first, ...second]).slice(0, limit)
}

/**
 * Searches within the sprint and project scope. A bare number is also looked up as a key in the
 * selected project, or else in each of `projects`.
 */
export async function searchScopedTaskPageJiraIssues(
  query: string,
  search: (jql: string, siteId?: string) => Promise<JiraIssue[]>,
  mode: 'input' | 'jql',
  currentSprint: boolean,
  projectFilter: JiraProjectReference | null,
  projects: readonly JiraProject[] | null,
  selectedSiteId: string | null,
  limit: number
): Promise<JiraInputSearchResult> {
  const scopeJql = (jql: string) => {
    const sprintJql = currentSprint ? withCurrentSprintClause(jql) : jql
    return projectFilter ? restrictJiraQueryToProject(sprintJql, projectFilter) : sprintJql
  }
  const scopedSearch = (jql: string) => search(scopeJql(jql))
  if (mode === 'jql' || !isBareJiraIssueNumber(query)) {
    return searchJiraIssuesByInput(query, scopedSearch, mode)
  }
  const bySite = new Map<string, string[]>()
  for (const project of projectFilter ? [projectFilter] : (projects ?? [])) {
    const siteId = project.siteId ?? selectedSiteId
    if (
      !siteId ||
      siteId.trim() !== siteId ||
      siteId === 'all' ||
      (!projectFilter && selectedSiteId !== 'all' && siteId !== selectedSiteId)
    ) {
      continue
    }
    const group = bySite.get(siteId) ?? []
    group.push(project.key)
    bySite.set(siteId, group)
  }
  const results = await Promise.allSettled(
    Array.from(bySite, ([siteId, projectKeys]) =>
      searchBoundedJiraKeys(
        listJiraIssueKeyCandidates(query, projectKeys),
        scopeJql,
        (jql) => search(jql, siteId),
        limit
      )
    )
  )
  const hits = results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
  const first = results[0]
  // All-sites text search can still reach sites missing from the project inventory.
  if (first?.status === 'rejected' && (projectFilter || selectedSiteId !== 'all')) {
    throw first.reason
  }
  const matches = results.length > 1 ? sortByUpdatedAtDescending(hits).slice(0, limit) : hits
  return { issues: await includeJiraTextMatches(query, scopedSearch, matches), jqlRejection: null }
}
