import type { ParsedTaskQuery } from '../../../../shared/work-items/task-query'
// Creation order aligns rich PR rows with numbered Search API issue pages.
export const WORK_ITEM_NUMBER_SORT_QUALIFIER = 'sort:created-desc'

// Why: `type:` matches no pull request, so an unscoped type filter must not fetch PRs.
export function isIssueOnlyScopeQuery(query: ParsedTaskQuery): boolean {
  return query.scope === 'all' && query.issueType !== null
}

export function buildSearchQueryString(
  ownerRepo: { owner: string; repo: string },
  query: ParsedTaskQuery
): string {
  const parts: string[] = [`repo:${ownerRepo.owner}/${ownerRepo.repo}`]
  if (query.scope === 'pr') {
    parts.push('is:pull-request')
  } else if (query.scope === 'issue') {
    parts.push('is:issue')
  }
  if (query.state === 'open') {
    parts.push('is:open')
  } else if (query.state === 'closed') {
    // GitHub considers merged PRs closed; exclude them from the closed-without-merge view.
    parts.push('is:closed')
    if (query.scope !== 'issue') {
      parts.push('-is:merged')
    }
  } else if (query.state === 'merged') {
    parts.push('is:merged')
  }
  if (query.draft) {
    parts.push('draft:true')
  }
  if (query.assignee) {
    parts.push(`assignee:${quoteGitHubSearchValue(query.assignee)}`)
  }
  // Why: `type:` is issue-only; on a PR search it empties the results.
  if (query.issueType && query.scope !== 'pr') {
    parts.push(`type:${quoteGitHubSearchValue(query.issueType)}`)
  }
  for (const author of query.authors) {
    parts.push(`author:${quoteGitHubSearchValue(author)}`)
  }
  if (query.reviewRequested) {
    parts.push(`review-requested:${quoteGitHubSearchValue(query.reviewRequested)}`)
  }
  if (query.reviewedBy) {
    parts.push(`reviewed-by:${quoteGitHubSearchValue(query.reviewedBy)}`)
  }
  for (const label of query.labels) {
    parts.push(`label:${quoteGitHubSearchValue(label)}`)
  }
  if (query.freeText) {
    parts.push(query.freeText)
  }
  return parts.join(' ')
}

export function quoteGitHubSearchValue(value: string): string {
  return /[\s"]/.test(value) ? `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"` : value
}

export function defaultOpenWorkItemQuery(): ParsedTaskQuery {
  return {
    scope: 'all',
    state: 'open',
    draft: false,
    assignee: null,
    issueType: null,
    authors: [],
    reviewRequested: null,
    reviewedBy: null,
    labels: [],
    freeText: ''
  }
}
