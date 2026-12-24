import { isClipboardTextByteLengthOverLimit } from '../../../../shared/clipboard/clipboard-text'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../shared/quick-open/quick-open-path-search'
import type { GitHubAssignableUser } from '../../../../shared/github/pull-requests/pull-request-types'

export type GitHubPRReviewerQueryState = {
  query: string
  isTooLarge: boolean
}

export const GITHUB_PR_REVIEWER_QUERY_MAX_BYTES = 2 * 1024

function isGitHubPRReviewerQueryTooLarge(
  query: string,
  maxBytes = GITHUB_PR_REVIEWER_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

export function getGitHubPRReviewerQueryState(input: string): GitHubPRReviewerQueryState {
  const query = input.trim().replace(/^@/, '')
  if (query && isGitHubPRReviewerQueryTooLarge(query)) {
    return { query: '', isTooLarge: true }
  }
  return { query: query.toLowerCase(), isTooLarge: false }
}

export function filterGitHubPRReviewerCandidates({
  candidates,
  queryState
}: {
  candidates: readonly GitHubAssignableUser[]
  queryState: GitHubPRReviewerQueryState
}): GitHubAssignableUser[] {
  if (queryState.isTooLarge) {
    return []
  }

  const query = toComposedSearchQuery(queryState.query)
  return [...candidates]
    .filter((user) => {
      const login = user.login.toLowerCase()
      return (
        query.lower.length === 0 ||
        includesComposedSearchText(login, query) ||
        includesComposedSearchText((user.name ?? '').toLowerCase(), query)
      )
    })
    .sort((a, b) => {
      const aLogin = a.login.toLowerCase()
      const bLogin = b.login.toLowerCase()
      const aStarts = aLogin.startsWith(query.lower)
      const bStarts = bLogin.startsWith(query.lower)
      if (aStarts !== bStarts) {
        return aStarts ? -1 : 1
      }
      return a.login.localeCompare(b.login)
    })
}
