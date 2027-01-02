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

// Augmenting-path matching handles overlapping composed/plain prefixes (e.g. "Jose José" on NFD names).
function matchesDistinctTokenPrefixes(
  fieldTokens: readonly string[],
  queryTokens: readonly ComposedSearchQuery[]
): boolean {
  if (queryTokens.length === 0 || fieldTokens.length < queryTokens.length) {
    return false
  }
  const assigned = new Int32Array(fieldTokens.length).fill(-1)
  const visited = new Uint8Array(fieldTokens.length)

  const assign = (queryIndex: number): boolean => {
    const queryToken = queryTokens[queryIndex]
    for (let i = 0; i < fieldTokens.length; i += 1) {
      if (
        visited[i] === 1 ||
        matchComposedSearchText(fieldTokens[i], queryToken, startsWithOrNull) === null
      ) {
        continue
      }
      visited[i] = 1
      if (assigned[i] === -1 || assign(assigned[i])) {
        assigned[i] = queryIndex
        return true
      }
    }
    return false
  }

  for (let queryIndex = 0; queryIndex < queryTokens.length; queryIndex += 1) {
    visited.fill(0)
    if (!assign(queryIndex)) {
      return false
    }
  }
  return true
}

function rankReviewerCandidate(
  foldedLogin: string,
  foldedName: string,
  phraseQuery: ComposedSearchQuery,
  queryTokens: readonly ComposedSearchQuery[]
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
    matchesDistinctTokenPrefixes(loginTokens, queryTokens) ||
    matchesDistinctTokenPrefixes(nameTokens, queryTokens)
  ) {
    return 3
  }

  if (
    queryTokens.length > 1 &&
    matchesDistinctTokenPrefixes([...loginTokens, ...nameTokens], queryTokens)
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

  const matched: { user: GitHubAssignableUser; rank: number }[] = []
  for (const user of users) {
    if (user.login.toLowerCase() === authorLogin) {
      continue
    }
    const rawCombined = user.name ? `${user.login}\n${user.name}` : user.login
    const foldedCombined = foldSearchText(rawCombined)
    if (!distinctWords.every((word) => includesComposedSearchText(foldedCombined, word))) {
      continue
    }
    const separator = foldedCombined.indexOf('\n')
    const foldedLogin = (
      separator === -1 ? foldedCombined : foldedCombined.slice(0, separator)
    ).trim()
    const foldedName =
      separator === -1
        ? ''
        : foldedCombined
            .slice(separator + 1)
            .trim()
            .replace(/\s+/g, ' ')
    matched.push({
      user,
      rank: rankReviewerCandidate(foldedLogin, foldedName, phraseQuery, queryTokens)
    })
  }

  matched.sort((a, b) => a.rank - b.rank)
  return matched.slice(0, MAX_REVIEWER_CANDIDATES).map((entry) => entry.user)
}
