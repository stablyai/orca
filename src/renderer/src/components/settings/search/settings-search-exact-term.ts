import {
  isSettingsSearchQueryTooLarge,
  normalizeSettingsSearchQuery,
  type SettingsSearchEntry
} from './settings-search'
import { getSettingsSearchQueryAlternatives } from './settings-search-synonyms'

/** Checks exact normalized labels and aliases without accepting prefixes or substrings. */
export function matchesExactSettingsSearchTerm(
  query: string,
  entries: SettingsSearchEntry | SettingsSearchEntry[]
): boolean {
  if (isSettingsSearchQueryTooLarge(query)) {
    return false
  }
  const normalizedQuery = normalizeSettingsSearchQuery(query)
  if (!normalizedQuery) {
    return false
  }

  const exactTerms = new Set([
    normalizedQuery,
    ...getSettingsSearchQueryAlternatives(normalizedQuery)
  ])
  const values = Array.isArray(entries) ? entries : [entries]
  return values.some((entry) =>
    [entry.title, entry.description, ...(entry.keywords ?? [])].some(
      (value) => value !== undefined && exactTerms.has(normalizeSettingsSearchQuery(value))
    )
  )
}
