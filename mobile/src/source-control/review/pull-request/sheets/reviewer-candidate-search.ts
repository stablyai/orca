import type { GitHubAssignableUser } from '#shared/github/pull-requests/pull-request-types'
import {
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import { foldSearchText } from '#shared/locale-lowercase-index'

// GitHub may return names decomposed (NFD) while typed queries are composed (NFC).
export function filterReviewerCandidates(
  users: readonly GitHubAssignableUser[],
  query: string,
  author: string | null | undefined
): GitHubAssignableUser[] {
  const words = toSearchWords(query.trim().replace(/^@/, ''))
  const authorLogin = author?.toLowerCase()
  return users
    .filter((user) => user.login.toLowerCase() !== authorLogin)
    .filter((user) => {
      const text = foldSearchText(`${user.login}\n${user.name ?? ''}`)
      return words.every((word) => includesComposedSearchText(text, word))
    })
    .slice(0, 20)
}
