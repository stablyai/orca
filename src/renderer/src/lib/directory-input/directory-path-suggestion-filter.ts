import { isClipboardTextByteLengthOverLimit } from '#shared/clipboard/clipboard-text'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'

export type WorktreeSymlinkPathSuggestion = {
  name: string
  isDirectory: boolean
}

type WorktreeSymlinkPathFilterState<T extends WorktreeSymlinkPathSuggestion> = {
  queryTrimmed: string
  filtered: T[]
  showLiteralItem: boolean
  isQueryTooLarge: boolean
}

const WORKTREE_SYMLINK_PATH_QUERY_MAX_BYTES = 2 * 1024
const WORKTREE_SYMLINK_PATH_MAX_SUGGESTIONS = 50

function isWorktreeSymlinkPathQueryTooLarge(
  query: string,
  maxBytes = WORKTREE_SYMLINK_PATH_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

export function getWorktreeSymlinkPathFilterState<T extends WorktreeSymlinkPathSuggestion>({
  query,
  suggestions,
  existingPaths,
  maxSuggestions = WORKTREE_SYMLINK_PATH_MAX_SUGGESTIONS,
  stripLeadingSlashes = true
}: {
  query: string
  suggestions: readonly T[]
  existingPaths: readonly string[]
  maxSuggestions?: number
  /** Sparse checkout rejects leading slashes instead of silently stripping them. */
  stripLeadingSlashes?: boolean
}): WorktreeSymlinkPathFilterState<T> {
  const trimmed = query.trim()
  const queryTrimmed = stripLeadingSlashes ? trimmed.replace(/^\/+/, '') : trimmed
  if (queryTrimmed && isWorktreeSymlinkPathQueryTooLarge(queryTrimmed)) {
    return {
      queryTrimmed: '',
      filtered: [],
      showLiteralItem: false,
      isQueryTooLarge: true
    }
  }

  const searchQuery = toComposedSearchQuery(foldSearchText(queryTrimmed))
  const matches = (entry: T): boolean =>
    includesComposedSearchText(foldSearchText(entry.name), searchQuery)
  let filtered: T[]
  if (queryTrimmed && Number.isInteger(maxSuggestions) && maxSuggestions >= 0) {
    filtered = []
    for (let index = 0; index < suggestions.length && filtered.length < maxSuggestions; index++) {
      if (!(index in suggestions)) {
        continue
      }
      const entry = suggestions[index]
      if (matches(entry)) {
        filtered.push(entry)
      }
    }
  } else {
    // Retain slice behavior for empty queries and unusual limits.
    filtered = (queryTrimmed ? suggestions.filter(matches) : suggestions).slice(0, maxSuggestions)
  }
  const hasExactMatch = filtered.some((entry) => entry.name === queryTrimmed)

  return {
    queryTrimmed,
    filtered,
    showLiteralItem:
      queryTrimmed.length > 0 && !hasExactMatch && !existingPaths.includes(queryTrimmed),
    isQueryTooLarge: false
  }
}
