import type { Repo } from '#shared/repository/repo-types'
import { isClipboardTextByteLengthOverLimit } from '#shared/clipboard/clipboard-text'
import {
  matchComposedSearchText,
  toComposedSearchQuery,
  type ComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import { foldSearchText } from '#shared/locale-lowercase-index'

// Path scores must exceed every display-name score; choose an offset above realistic display-name lengths.
const PATH_SCORE_OFFSET = 1000
const REPO_SEARCH_QUERY_MAX_BYTES = 2 * 1024

type SearchedRepo = Pick<Repo, 'displayName' | 'path'>

type RepoMatch<T> = {
  repo: T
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
  return toComposedSearchQuery(foldSearchText(rawQuery.trim()))
}

// The index is only a ranking score (fallback hits index the composed text).
export function indexOfRepoSearchText(text: string, query: RepoSearchQuery): number {
  return matchComposedSearchText(foldSearchText(text), query, indexOfOrNull) ?? -1
}

function indexOfOrNull(text: string, query: string): number | null {
  const index = text.indexOf(query)
  return index === -1 ? null : index
}

function matchScore(repo: SearchedRepo, query: RepoSearchQuery): number | null {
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

export function searchRepos<T extends SearchedRepo>(
  repos: readonly T[],
  rawQuery: string
): readonly T[] {
  if (isRepoSearchQueryTooLarge(rawQuery)) {
    return []
  }
  const query = toRepoSearchQuery(rawQuery)
  if (!query.lower) {
    return repos
  }

  const matches: RepoMatch<T>[] = []
  for (const [index, repo] of repos.entries()) {
    const score = matchScore(repo, query)
    if (score !== null) {
      matches.push({ repo, score, index })
    }
  }

  matches.sort((a, b) => a.score - b.score || a.index - b.index)
  return matches.map((match) => match.repo)
}
