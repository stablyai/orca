import { isClipboardTextByteLengthOverLimit } from '#shared/clipboard/clipboard-text'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  NON_ASCII,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import { foldLatinAccents } from '#shared/text/latin-accent-folding'

type GitHubMentionOption = {
  login: string
  name?: string | null
}

const GITHUB_MENTION_QUERY_MAX_BYTES = 2 * 1024
const GITHUB_MENTION_OPTION_LIMIT = 8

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
  if (!normalizedQuery.lower) {
    return options.slice(0, limit)
  }
  // Accents fold too: `jose` finds a person named José, and `josé` finds the login jose.
  const plainQuery = toComposedSearchQuery(foldLatinAccents(normalizedQuery.lower))
  const queryFolds = plainQuery.lower !== normalizedQuery.lower
  const exact: T[] = []
  const withoutAccents: T[] = []
  for (const option of options) {
    const login = foldSearchText(option.login)
    // Why: most of the list is team members, who come without a name.
    const name = option.name ? foldSearchText(option.name) : ''
    if (
      includesComposedSearchText(login, normalizedQuery) ||
      includesComposedSearchText(name, normalizedQuery)
    ) {
      exact.push(option)
      continue
    }
    const nameFolds = name !== '' && NON_ASCII.test(name)
    // Why: this runs per keystroke for every person; with nothing to fold on either side the
    // match above already answered.
    if (!queryFolds && !nameFolds) {
      continue
    }
    if (
      includesComposedSearchText(login, plainQuery) ||
      includesComposedSearchText(nameFolds ? foldLatinAccents(name) : name, plainQuery)
    ) {
      withoutAccents.push(option)
    }
  }
  // Why: the list is cut at `limit`; a looser match must not push out a person it showed before.
  return [...exact, ...withoutAccents].slice(0, limit)
}
