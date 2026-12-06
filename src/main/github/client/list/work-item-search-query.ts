import type { ParsedTaskQuery } from '../../../../shared/work-items/task-query'
// Creation order aligns rich PR rows with numbered Search API issue pages.
export const WORK_ITEM_NUMBER_SORT_QUALIFIER = 'sort:created-desc'

/** A null repository searches every repository the account can see. `advanced` targets
 *  ISSUE_ADVANCED, which ANDs repeated author: terms and splits the whole query at a bare OR;
 *  its callers pass only free text that canGroupSearchText accepts. */
export function buildSearchQueryString(
  ownerRepo: { owner: string; repo: string } | null,
  query: ParsedTaskQuery,
  { advanced = false }: { advanced?: boolean } = {}
): string {
  const parts: string[] = ownerRepo ? [`repo:${ownerRepo.owner}/${ownerRepo.repo}`] : []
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
  const authorTerms = query.authors.map((author) => `author:${quoteGitHubSearchValue(author)}`)
  // Legacy search already ORs repeated author: terms and finds nothing for a group.
  parts.push(
    ...(advanced && authorTerms.length > 1 ? [`(${authorTerms.join(' OR ')})`] : authorTerms)
  )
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
    // Legacy search keeps a typed OR among the text terms but reads parentheses around qualifiers as text.
    parts.push(advanced ? `(${query.freeText})` : query.freeText)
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
    authors: [],
    reviewRequested: null,
    reviewedBy: null,
    labels: [],
    freeText: ''
  }
}
