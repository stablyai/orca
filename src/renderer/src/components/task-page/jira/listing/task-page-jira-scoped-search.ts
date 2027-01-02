import { isRuntimeProviderSearchQueryWithinLimit } from '@/runtime/issue-search/runtime-provider-search-bounds'
import type { JiraIssue, JiraProject } from '#shared/jira/jira-types'
import { withCurrentSprintClause } from '#shared/jira/jira-jql-predicate'
import {
  restrictJiraQueryToProject,
  type JiraProjectReference
} from '#shared/jira/jira-project-reference'
import { sortByUpdatedAtDescending } from '#shared/collections/updated-at-order'
import {
  buildJiraIssueKeysJql,
  isBareJiraIssueNumber,
  listJiraIssueKeyCandidates
} from '#shared/jira/jira-search-input-jql'
import {
  includeJiraTextMatches,
  searchJiraIssueKeys,
  searchJiraIssuesByInput,
  type JiraInputSearchResult
} from '#shared/jira/jira-issue-input-search'

function splitJiraKeysToFit(keys: string[], scopeJql: (jql: string) => string): string[][] {
  if (isRuntimeProviderSearchQueryWithinLimit(scopeJql(buildJiraIssueKeysJql(keys)))) {
    return [keys]
  }
  if (keys.length <= 1) {
    return []
  }
  const middle = Math.floor(keys.length / 2)
  return [
    ...splitJiraKeysToFit(keys.slice(0, middle), scopeJql),
    ...splitJiraKeysToFit(keys.slice(middle), scopeJql)
  ]
}

async function searchBoundedJiraKeys(
  keys: string[],
  scopeJql: (jql: string) => string,
  search: (jql: string, siteId?: string, isKeyLookup?: boolean) => Promise<JiraIssue[]>,
  limit: number
): Promise<JiraIssue[]> {
  const batches = splitJiraKeysToFit(keys, scopeJql)
  const searchBatch = (batch: string[]) =>
    searchJiraIssueKeys(batch, (jql, ...rest) => search(scopeJql(jql), ...rest))
  if (batches.length === 1) {
    return searchBatch(batches[0])
  }
  const hits: JiraIssue[] = []
  // Keep one request at a time per site when a scoped query needs splitting.
  for (const batch of batches) {
    try {
      hits.push(...(await searchBatch(batch)))
    } catch {
      // Keep earlier hits; the text search that follows reports a real outage.
      break
    }
  }
  return sortByUpdatedAtDescending(hits).slice(0, limit)
}

/**
 * Searches within the sprint and project scope. A bare number is also looked up as a key in the
 * selected project, or else in each of `projects`.
 */
export async function searchScopedTaskPageJiraIssues(
  query: string,
  search: (jql: string, siteId?: string, isKeyLookup?: boolean) => Promise<JiraIssue[]>,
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
  const scopedSearch = (jql: string, siteId?: string, isKeyLookup?: boolean) =>
    search(scopeJql(jql), siteId, isKeyLookup)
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
        (jql, _, isKeyLookup) => search(jql, siteId, isKeyLookup),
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
