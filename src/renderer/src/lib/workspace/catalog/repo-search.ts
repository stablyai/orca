import type { Repo } from '../../../../../shared/repository/repo-types'
import { isClipboardTextByteLengthOverLimit } from '../../../../../shared/clipboard/clipboard-text'
import {
  matchComposedSearchText,
  toComposedSearchQuery,
  type ComposedSearchQuery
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

export type RepoSearchQuery = ComposedSearchQuery

export function toRepoSearchQuery(rawQuery: string): RepoSearchQuery {
  return toComposedSearchQuery(rawQuery.trim())
}

// The index is only a ranking score (fallback hits index the composed text).
export function indexOfRepoSearchText(text: string, query: RepoSearchQuery): number {
  return matchComposedSearchText(text.toLowerCase(), query, indexOfOrNull) ?? -1
}

function indexOfOrNull(text: string, query: string): number | null {
  const index = text.indexOf(query)
  return index === -1 ? null : index
}

// cmdk calls the filter once per row with the same search; prepare the query once per search string.
let lastSearch: { search: string; query: RepoSearchQuery } | null = null

function prepareProjectSearch(search: string): RepoSearchQuery {
  if (lastSearch?.search !== search) {
    lastSearch = { search, query: toRepoSearchQuery(search) }
  }
  return lastSearch.query
}

export function projectCommandFilter(_value: string, search: string, keywords?: string[]): number {
  const query = prepareProjectSearch(search)
  if (!query.lower) {
    return 1
  }

  const [displayName = '', path = ''] = keywords ?? []
  const displayNameIndex = indexOfRepoSearchText(displayName, query)
  if (displayNameIndex !== -1) {
    return 2 + 1 / (displayNameIndex + 1)
  }

  const pathIndex = indexOfRepoSearchText(path, query)
  if (pathIndex !== -1) {
    return 1 + 1 / (pathIndex + 1)
  }

  return 0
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
  const query = toRepoSearchQuery(rawQuery)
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
