import type { GitHubAssignableUser } from '../../../../../../src/shared/github/pull-requests/pull-request-types'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../../../src/shared/quick-open/quick-open-path-search'
import { foldSearchText } from '../../../../../../src/shared/locale-lowercase-index'

// GitHub may return names decomposed (NFD) while typed queries are composed (NFC).
export function filterReviewerCandidates(
  users: readonly GitHubAssignableUser[],
  query: string,
  author: string | null | undefined
): GitHubAssignableUser[] {
  const q = toComposedSearchQuery(foldSearchText(query.trim().replace(/^@/, '')))
  const authorLogin = author?.toLowerCase()
  return users
    .filter((user) => user.login.toLowerCase() !== authorLogin)
    .filter(
      (user) =>
        includesComposedSearchText(foldSearchText(user.login), q) ||
        includesComposedSearchText(foldSearchText(user.name ?? ''), q)
    )
    .slice(0, 20)
}
