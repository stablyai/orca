import { isClipboardTextByteLengthOverLimit } from '#shared/clipboard/clipboard-text'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toSearchWords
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
  maxSuggestions = WORKTREE_SYMLINK_PATH_MAX_SUGGESTIONS
}: {
  query: string
  suggestions: readonly T[]
  existingPaths: readonly string[]
  maxSuggestions?: number
}): WorktreeSymlinkPathFilterState<T> {
  const queryTrimmed = query.trim().replace(/^\/+/, '')
  if (queryTrimmed && isWorktreeSymlinkPathQueryTooLarge(queryTrimmed)) {
    return {
      queryTrimmed: '',
      filtered: [],
      showLiteralItem: false,
      isQueryTooLarge: true
    }
  }

  const searchWords = toSearchWords(queryTrimmed)
  const matches = (entry: T): boolean => {
    const foldedName = foldSearchText(entry.name)
    return searchWords.every((word) => includesComposedSearchText(foldedName, word))
  }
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
