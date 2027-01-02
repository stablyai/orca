import type { Repo } from '#shared/repository/repo-types'
import { isClipboardTextByteLengthOverLimit } from '#shared/clipboard/clipboard-text'
import {
  includesComposedSearchText,
  matchComposedSearchText,
  toComposedSearchQuery,
  toSearchWords,
  type ComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import { foldSearchText } from '#shared/locale-lowercase-index'

// Path scores must exceed every display-name score; choose an offset above realistic display-name lengths.
const PATH_SCORE_OFFSET = 1000
const REPO_SEARCH_QUERY_MAX_BYTES = 2 * 1024

type SearchText = { names: readonly string[]; paths: readonly string[] }

export function isRepoSearchQueryTooLarge(
  query: string,
  maxBytes = REPO_SEARCH_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

export type RepoSearchQuery = ComposedSearchQuery & {
  readonly words: readonly ComposedSearchQuery[]
}

export function toRepoSearchQuery(rawQuery: string): RepoSearchQuery {
  return {
    ...toComposedSearchQuery(foldSearchText(rawQuery.trim())),
    words: toSearchWords(rawQuery)
  }
}

// The index is only a ranking score (fallback hits index the composed text).
function indexOfRepoSearchText(text: string, query: RepoSearchQuery): number {
  return matchComposedSearchText(foldSearchText(text), query, indexOfOrNull) ?? -1
}

function indexOfOrNull(text: string, query: string): number | null {
  const index = text.indexOf(query)
  return index === -1 ? null : index
}

function lowestMatchIndex(texts: readonly string[], query: RepoSearchQuery): number | null {
  const indexes = texts
    .map((text) => indexOfRepoSearchText(text, query))
    .filter((index) => index !== -1)
  return indexes.length > 0 ? Math.min(...indexes) : null
}

function matchesAllWords(
  texts: readonly string[],
  words: readonly ComposedSearchQuery[]
): boolean {
  if (texts.length === 0) {
    return false
  }
  const combined = foldSearchText(texts.join(' '))
  return words.every((word) => includesComposedSearchText(combined, word))
}

/** Lower is better; null when nothing matches. */
export function repoSearchScore(
  { names, paths }: SearchText,
  query: RepoSearchQuery
): number | null {
  const nameIndex = lowestMatchIndex(names, query)
  if (nameIndex !== null) {
    return nameIndex
  }
  const hasWordFallback =
    query.words.length > 0 && (query.words.length > 1 || query.words[0].lower !== query.lower)
  if (hasWordFallback && matchesAllWords(names, query.words)) {
    return PATH_SCORE_OFFSET - 1
  }
  // Name hits outrank paths (#379); paths only disambiguate fallback matches.
  const pathIndex = lowestMatchIndex(paths, query)
  if (pathIndex !== null) {
    return PATH_SCORE_OFFSET + pathIndex
  }
  if (hasWordFallback && matchesAllWords([...names, ...paths], query.words)) {
    return PATH_SCORE_OFFSET * 2
  }
  return null
}

export function searchRepos<T extends Pick<Repo, 'displayName'> & { path?: string }>(
  repos: readonly T[],
  rawQuery: string
): readonly T[] {
  return searchByNameAndPath(repos, rawQuery, (repo) => ({
    names: [repo.displayName],
    paths: repo.path ? [repo.path] : []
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
    const score = repoSearchScore(textOf(item), query)
    if (score !== null) {
      matches.push({ item, score, index })
    }
  }

  matches.sort((a, b) => a.score - b.score || a.index - b.index)
  return matches.map((match) => match.item)
}
