import type { Repo } from '../../../../../../shared/repository/repo-types'
import { foldSettingsSearchText, normalizeSettingsSearchQuery } from '../../search/settings-search'

export function matchesRepositoryIdentitySearch(query: string, repo: Repo): boolean {
  const normalizedQuery = normalizeSettingsSearchQuery(query)
  if (!normalizedQuery) {
    return false
  }
  return [repo.displayName, repo.path].some((value) =>
    foldSettingsSearchText(value).includes(normalizedQuery)
  )
}
