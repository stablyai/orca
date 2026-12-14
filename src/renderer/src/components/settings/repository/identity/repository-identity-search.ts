import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { SettingsCheckoutGroup } from '../../navigation/settings-project-list'
import { foldSettingsSearchText, normalizeSettingsSearchQuery } from '../../search/settings-search'

export function matchesRepositoryIdentitySearch(
  query: string,
  repo: Repo,
  group?: SettingsCheckoutGroup
): boolean {
  const normalizedQuery = normalizeSettingsSearchQuery(query)
  if (!normalizedQuery) {
    return false
  }
  const labels = group
    ? [group.displayName, ...group.searchKeywords]
    : [repo.displayName, repo.path]
  return labels.some((value) => foldSettingsSearchText(value).includes(normalizedQuery))
}
