import type { Repo } from '#shared/repository/repo-types'
import {
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import { foldSettingsSearchText, normalizeSettingsSearchQuery } from '../../search/settings-search'

export function matchesRepositoryIdentitySearch(query: string, repo: Repo): boolean {
  const searchWords = toSearchWords(normalizeSettingsSearchQuery(query))
  if (searchWords.length === 0) {
    return false
  }
  const text = foldSettingsSearchText(`${repo.displayName}\n${repo.path}`)
  return searchWords.every((word) => includesComposedSearchText(text, word))
}
