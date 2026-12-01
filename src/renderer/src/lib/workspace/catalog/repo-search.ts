import type { Repo } from '../../../../../shared/repository/repo-types'
import { isClipboardTextByteLengthOverLimit } from '../../../../../shared/clipboard/clipboard-text'
import {
  NON_ASCII,
  composeQuickOpenText
} from '../../../../../shared/quick-open/quick-open-path-search'

// Path scores must exceed every display-name score; choose an offset above realistic display-name lengths.
const PATH_SCORE_OFFSET = 1000
export const REPO_SEARCH_QUERY_MAX_BYTES = 2 * 1024

type RepoMatch = {
  repo: Repo
  score: number
  index: number
}

export function isRepoSearchQueryTooLarge(
  query: string,
  maxBytes = REPO_SEARCH_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

export type RepoSearchQuery = { lower: string; composed: string | null }

// Compose after lowercasing; NFC first can leave J + U+030C split. ASCII
// queries skip the composed fallback, which only helps non-ASCII queries.
export function toRepoSearchQuery(trimmedQuery: string): RepoSearchQuery {
  const lower = trimmedQuery.toLowerCase()
  return { lower, composed: NON_ASCII.test(lower) ? lower.normalize('NFC') : null }
}

// Plain match first keeps hits like 'cafe' in a decomposed 'Café'; the composed
// fallback lets typed text find names macOS stored decomposed (NFD). The index
// is only a ranking score (fallback hits index the composed text).
export function indexOfRepoSearchText(text: string, query: RepoSearchQuery): number {
  const lower = text.toLowerCase()
  const index = lower.indexOf(query.lower)
  return index !== -1 || query.composed === null
    ? index
    : composeQuickOpenText(lower).indexOf(query.composed)
}

function matchScore(repo: Repo, query: RepoSearchQuery): number | null {
  const displayNameIndex = indexOfRepoSearchText(repo.displayName, query)
  if (displayNameIndex !== -1) {
    return displayNameIndex
  }

  const pathIndex = indexOfRepoSearchText(repo.path, query)
  if (pathIndex !== -1) {
    // Name hits outrank paths (#379); paths only disambiguate fallback matches.
    return PATH_SCORE_OFFSET + pathIndex
  }

  return null
}

export function searchRepos(repos: readonly Repo[], rawQuery: string): readonly Repo[] {
  if (isRepoSearchQueryTooLarge(rawQuery)) {
    return []
  }
  const query = toRepoSearchQuery(rawQuery.trim())
  if (!query.lower) {
    return repos
  }

  const matches: RepoMatch[] = []
  for (const [index, repo] of repos.entries()) {
    const score = matchScore(repo, query)
    if (score !== null) {
      matches.push({ repo, score, index })
    }
  }

  matches.sort((a, b) => a.score - b.score || a.index - b.index)
  return matches.map((match) => match.repo)
}
