import { isClipboardTextByteLengthOverLimit } from '../../../../shared/clipboard/clipboard-text'
import type { GitHubAssignableUser } from '../../../../shared/github/pull-requests/pull-request-types'
import { composeQuickOpenText } from '../../../../shared/quick-open/quick-open-path-search'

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

function normalizeReviewerSearchText(text: string): string {
  return composeQuickOpenText(text.toLowerCase())
}

export function getGitHubPRReviewerQueryState(input: string): GitHubPRReviewerQueryState {
  const query = input.trim().replace(/^@/, '')
  if (query && isGitHubPRReviewerQueryTooLarge(query)) {
    return { query: '', isTooLarge: true }
  }
  return { query: normalizeReviewerSearchText(query), isTooLarge: false }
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

  const query = normalizeReviewerSearchText(queryState.query)
  return [...candidates]
    .filter((user) => {
      const login = normalizeReviewerSearchText(user.login)
      return (
        query.length === 0 ||
        login.includes(query) ||
        normalizeReviewerSearchText(user.name ?? '').includes(query)
      )
    })
    .sort((a, b) => {
      const aLogin = normalizeReviewerSearchText(a.login)
      const bLogin = normalizeReviewerSearchText(b.login)
      const aStarts = aLogin.startsWith(query)
      const bStarts = bLogin.startsWith(query)
      if (aStarts !== bStarts) {
        return aStarts ? -1 : 1
      }
      return a.login.localeCompare(b.login)
    })
}
