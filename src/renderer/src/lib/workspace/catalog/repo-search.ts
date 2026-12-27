import type { Repo } from '../../../../../shared/repository/repo-types'
import { isClipboardTextByteLengthOverLimit } from '../../../../../shared/clipboard/clipboard-text'
import {
  matchComposedSearchText,
  toComposedSearchQuery,
  type ComposedSearchQuery
} from '../../../../../shared/quick-open/quick-open-path-search'
import { foldSearchText } from '#shared/locale-lowercase-index'

// Path scores must exceed every display-name score; choose an offset above realistic display-name lengths.
const PATH_SCORE_OFFSET = 1000
export const REPO_SEARCH_QUERY_MAX_BYTES = 2 * 1024

type SearchText = { name: string; paths: readonly string[] }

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

function matchScore({ name, paths }: SearchText, query: RepoSearchQuery): number | null {
  const nameIndex = indexOfRepoSearchText(name, query)
  if (nameIndex !== -1) {
    return nameIndex
  }

  const pathIndexes = paths
    .map((path) => indexOfRepoSearchText(path, query))
    .filter((index) => index !== -1)
  // Name hits outrank paths (#379); paths only disambiguate fallback matches.
  return pathIndexes.length > 0 ? PATH_SCORE_OFFSET + Math.min(...pathIndexes) : null
}

export function searchRepos(repos: readonly Repo[], rawQuery: string): readonly Repo[] {
  return searchByNameAndPath(repos, rawQuery, (repo) => ({
    name: repo.displayName,
    paths: [repo.path]
  }))
}

export function searchByNameAndPath<Item>(
  items: readonly Item[],
  rawQuery: string,
  textOf: (item: Item) => SearchText
): readonly Item[] {
  if (isRepoSearchQueryTooLarge(rawQuery)) {
    return []
  }
  const query = toRepoSearchQuery(rawQuery)
  if (!query.lower) {
    return items
  }

  const matches: { item: Item; score: number; index: number }[] = []
  for (const [index, item] of items.entries()) {
    const score = matchScore(textOf(item), query)
    if (score !== null) {
      matches.push({ item, score, index })
    }
  }

  matches.sort((a, b) => a.score - b.score || a.index - b.index)
  return matches.map((match) => match.item)
}
