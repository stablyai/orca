import { isClipboardTextByteLengthOverLimit } from '#shared/clipboard/clipboard-text'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import type { GitHubAssignableUser } from '#shared/github/pull-requests/pull-request-types'

type GitHubPRReviewerQueryState = {
  query: string
  isTooLarge: boolean
}

const GITHUB_PR_REVIEWER_QUERY_MAX_BYTES = 2 * 1024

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

  const words = toSearchWords(queryState.query)
  const prefix = foldSearchText(queryState.query)
  return [...candidates]
    .filter((user) => {
      if (words.length === 0) {
        return true
      }
      const login = foldSearchText(user.login)
      const name = user.name ? foldSearchText(user.name) : ''
      return words.every(
        (word) => includesComposedSearchText(login, word) || includesComposedSearchText(name, word)
      )
    })
    .sort((a, b) => {
      const aLogin = foldSearchText(a.login)
      const bLogin = foldSearchText(b.login)
      const aStarts = aLogin.startsWith(prefix)
      const bStarts = bLogin.startsWith(prefix)
      if (aStarts !== bStarts) {
        return aStarts ? -1 : 1
      }
      return a.login.localeCompare(b.login)
    })
}
