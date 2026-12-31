import {
  quoteSearchValue,
  tokenizeTaskSearchQuery
} from '../../../../shared/work-items/search-query-tokens'
import type { ParsedTaskQuery } from '../../../../shared/work-items/task-query'
// Creation order aligns rich PR rows with numbered Search API issue pages.
export const WORK_ITEM_NUMBER_SORT_QUALIFIER = 'sort:created-desc'
export type WorkItemListSort = 'created' | 'updated'

export function workItemSortQualifier(sort?: WorkItemListSort): string {
  return sort === 'updated' ? 'sort:updated-desc' : WORK_ITEM_NUMBER_SORT_QUALIFIER
}

// Named because text such as `node:http` or `index.js:1:1` also contains a colon.
// Not `status` or `category`: advanced search rejects unknown values, as in `crash OR (status:500)`.
const GITHUB_QUALIFIER =
  /(?:^|[\s(])-?(?:archived|assignee|author|base|blocked-by|blocking|closed|commenter|comments|created|draft|field\.[^\s:(]+|has|head|in|interactions|involves|is|label|language|linked|mentions|merged|milestone|no|org|parent-issue|project|reactions|reason|repo|review|review-involves|review-requested|reviewed-by|state|sub-issue|team|team-review-requested|type|updated|user|user-review-requested):\S/i

// GitHub's legacy search returns nothing for a qualifier inside a parenthesized group.
function needsAdvancedSearch(freeText: string): boolean {
  return tokenizeTaskSearchQuery(freeText).some(
    ({ value, grouped }) =>
      // The optional closing quote keeps unclosed quotes from rescanning the rest (O(n^2)).
      grouped && GITHUB_QUALIFIER.test(value.replaceAll(/"(?:\\.|[^"\\])*"?/g, '""'))
  )
}

/** `search` is only correct with the search type `advanced` selects. */
export function buildWorkItemSearch(
  ownerRepo: { owner: string; repo: string },
  query: ParsedTaskQuery
): { search: string; advanced: boolean } {
  const advanced = needsAdvancedSearch(query.freeText)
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
  const authorTerms = query.authors.map((author) => `author:${quoteGitHubSearchValue(author)}`)
  // Legacy search ORs repeated author:, but advanced search ANDs them.
  if (advanced && authorTerms.length > 1) {
    parts.push(`(${authorTerms.join(' OR ')})`)
  } else {
    parts.push(...authorTerms)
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
    // Otherwise a top-level OR in advanced search escapes repo: and the other filters.
    parts.push(advanced ? `(${query.freeText})` : query.freeText)
  }
  return { search: parts.join(' '), advanced }
}

export function quoteGitHubSearchValue(value: string): string {
  return /[\s"]/.test(value) ? quoteSearchValue(value) : value
}

// Wrapping a leading/trailing bare boolean operator makes GitHub's advanced search return 0 results.
const DANGLING_BOOLEAN_OPERATOR = /^(?:AND|OR)(?=\s|$)|(?:^|\s)(?:AND|OR|NOT)$/

function scanSearchTextForGrouping(text: string): { canGroup: boolean; hasTopLevelOr: boolean } {
  let depth = 0
  let quoted = false
  let escaped = false
  let hasTopLevelOr = false
  let token = ''
  for (let i = 0; i <= text.length; i += 1) {
    const char = text[i]
    if (quoted) {
      if (escaped) {
        escaped = false
      } else if (char === '\\') {
        escaped = true
      } else if (char === '"') {
        quoted = false
      }
      continue
    }
    if (char === undefined || /\s/.test(char)) {
      if (depth === 0) {
        if (token === 'OR') {
          hasTopLevelOr = true
        }
        token = ''
      }
      continue
    }
    if (char === '\\') {
      return { canGroup: false, hasTopLevelOr: false }
    }
    if (char === '"') {
      quoted = true
    } else if (char === '(') {
      depth += 1
    } else if (char === ')') {
      depth -= 1
      if (depth < 0) {
        return { canGroup: false, hasTopLevelOr: false }
      }
    }
    if (depth === 0 || (char === '(' && depth === 1)) {
      token += char
    }
  }
  return depth === 0 && !quoted
    ? { canGroup: true, hasTopLevelOr }
    : { canGroup: false, hasTopLevelOr: false }
}

export function canGroupSearchText(text: string): boolean {
  return scanSearchTextForGrouping(text).canGroup
}

export function wrapTopLevelOrSearchText(text: string): string {
  return scanSearchTextForGrouping(text).hasTopLevelOr && !DANGLING_BOOLEAN_OPERATOR.test(text)
    ? `(${text})`
    : text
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
