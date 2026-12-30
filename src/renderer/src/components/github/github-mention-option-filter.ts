import { isClipboardTextByteLengthOverLimit } from '../../../../shared/clipboard/clipboard-text'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'

export type GitHubMentionOption = {
  login: string
  name?: string | null
}

export const GITHUB_MENTION_QUERY_MAX_BYTES = 2 * 1024
export const GITHUB_MENTION_OPTION_LIMIT = 8

function isGitHubMentionQueryTooLarge(
  query: string,
  maxBytes = GITHUB_MENTION_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

export function filterGitHubMentionOptions<T extends GitHubMentionOption>(
  options: readonly T[],
  query: string,
  limit = GITHUB_MENTION_OPTION_LIMIT
): T[] {
  if (query && isGitHubMentionQueryTooLarge(query)) {
    return []
  }

  const normalizedQuery = toComposedSearchQuery(foldSearchText(query))
  const filtered = normalizedQuery.lower
    ? options.filter(
        (option) =>
          includesComposedSearchText(foldSearchText(option.login), normalizedQuery) ||
          includesComposedSearchText(foldSearchText(option.name ?? ''), normalizedQuery)
      )
    : options
  return filtered.slice(0, limit)
}
