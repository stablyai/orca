import type { GitHubAssignableUser } from '#shared/github/pull-requests/pull-request-types'
import {
  includesComposedSearchText,
  matchComposedSearchText,
  toComposedSearchQuery,
  type ComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import { foldSearchText } from '#shared/locale-lowercase-index'

const MAX_REVIEWER_CANDIDATES = 20
const TOKEN_SPLIT = /[^\p{L}\p{N}\p{M}]+/u

const equalsOrNull = (text: string, query: string): true | null => (text === query ? true : null)
const startsWithOrNull = (text: string, query: string): true | null =>
  text.startsWith(query) ? true : null

function toTokens(text: string): string[] {
  return text.split(TOKEN_SPLIT).filter(Boolean)
}

function hasContiguousTokens(
  fieldTokens: readonly string[],
  queryTokens: readonly ComposedSearchQuery[]
): boolean {
  const count = queryTokens.length
  if (count === 0 || fieldTokens.length < count) {
    return false
  }
  for (let start = 0; start <= fieldTokens.length - count; start += 1) {
    let matched = true
    for (let offset = 0; offset < count; offset += 1) {
      if (
        matchComposedSearchText(fieldTokens[start + offset], queryTokens[offset], equalsOrNull) ===
        null
      ) {
        matched = false
        break
      }
    }
    if (matched) {
      return true
    }
  }
  return false
}

// Prefix sets form a tree, so matching longer query tokens first finds a distinct assignment if one exists.
function matchesDistinctTokenPrefixes(
  fieldTokens: readonly string[],
  queryTokensByLength: readonly ComposedSearchQuery[]
): boolean {
  if (queryTokensByLength.length === 0 || fieldTokens.length < queryTokensByLength.length) {
    return false
  }
  const used = new Uint8Array(fieldTokens.length)
  for (const queryToken of queryTokensByLength) {
    let found = false
    for (let i = 0; i < fieldTokens.length; i += 1) {
      if (
        used[i] === 0 &&
        matchComposedSearchText(fieldTokens[i], queryToken, startsWithOrNull) !== null
      ) {
        used[i] = 1
        found = true
        break
      }
    }
    if (!found) {
      return false
    }
  }
  return true
}

function rankReviewerCandidate(
  foldedLogin: string,
  foldedName: string,
  phraseQuery: ComposedSearchQuery,
  queryTokens: readonly ComposedSearchQuery[],
  queryTokensByLength: readonly ComposedSearchQuery[]
): number {
  if (
    matchComposedSearchText(foldedLogin, phraseQuery, equalsOrNull) !== null ||
    matchComposedSearchText(foldedName, phraseQuery, equalsOrNull) !== null
  ) {
    return 0
  }

  const loginTokens = toTokens(foldedLogin)
  const nameTokens = toTokens(foldedName)
  if (
    hasContiguousTokens(loginTokens, queryTokens) ||
    hasContiguousTokens(nameTokens, queryTokens)
  ) {
    return 1
  }

  if (
    matchComposedSearchText(foldedLogin, phraseQuery, startsWithOrNull) !== null ||
    matchComposedSearchText(foldedName, phraseQuery, startsWithOrNull) !== null
  ) {
    return 2
  }

  if (
    matchesDistinctTokenPrefixes(loginTokens, queryTokensByLength) ||
    matchesDistinctTokenPrefixes(nameTokens, queryTokensByLength)
  ) {
    return 3
  }

  if (
    queryTokensByLength.length > 1 &&
    matchesDistinctTokenPrefixes([...loginTokens, ...nameTokens], queryTokensByLength)
  ) {
    return 4
  }

  if (
    includesComposedSearchText(foldedLogin, phraseQuery) ||
    includesComposedSearchText(foldedName, phraseQuery)
  ) {
    return 5
  }

  return 6
}

// GitHub may return names decomposed (NFD) while typed queries are composed (NFC).
export function filterReviewerCandidates(
  users: readonly GitHubAssignableUser[],
  query: string,
  author: string | null | undefined
): GitHubAssignableUser[] {
  const authorLogin = author?.toLowerCase()
  const rawWords = foldSearchText(query.trim().replace(/^@/, '')).split(/\s+/).filter(Boolean)

  if (rawWords.length === 0) {
    return users
      .filter((user) => user.login.toLowerCase() !== authorLogin)
      .slice(0, MAX_REVIEWER_CANDIDATES)
  }

  const phrase = rawWords.join(' ')
  const phraseQuery = toComposedSearchQuery(phrase)
  const distinctWords = [...new Set(rawWords)].map(toComposedSearchQuery)
  const queryTokens = toTokens(phrase).map(toComposedSearchQuery)
  const queryTokensByLength = [...queryTokens].sort((a, b) => b.lower.length - a.lower.length)

  const matched: { user: GitHubAssignableUser; rank: number }[] = []
  for (const user of users) {
    if (user.login.toLowerCase() === authorLogin) {
      continue
    }
    const foldedLogin = foldSearchText(user.login).trim()
    const foldedName = foldSearchText(user.name ?? '')
      .trim()
      .replace(/\s+/g, ' ')
    const combined = foldedName ? `${foldedLogin}\n${foldedName}` : foldedLogin
    if (!distinctWords.every((word) => includesComposedSearchText(combined, word))) {
      continue
    }
    matched.push({
      user,
      rank: rankReviewerCandidate(
        foldedLogin,
        foldedName,
        phraseQuery,
        queryTokens,
        queryTokensByLength
      )
    })
  }

  matched.sort((a, b) => a.rank - b.rank)
  return matched.slice(0, MAX_REVIEWER_CANDIDATES).map((entry) => entry.user)
}
