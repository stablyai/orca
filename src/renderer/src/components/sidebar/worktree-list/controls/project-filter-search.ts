import {
  indexOfRepoSearchText,
  isRepoSearchQueryTooLarge,
  toRepoSearchQuery
} from '@/lib/workspace/catalog/repo-search'
import type { ProjectFilterEntry } from '../../../../../../shared/sidebar-list/sections/project-filter-entries'

export function searchProjectEntries(
  entries: readonly ProjectFilterEntry[],
  rawQuery: string
): readonly ProjectFilterEntry[] {
  if (isRepoSearchQueryTooLarge(rawQuery)) {
    return []
  }
  const query = toRepoSearchQuery(rawQuery)
  if (!query.lower) {
    return entries
  }
  return entries.filter(
    (entry) =>
      indexOfRepoSearchText(entry.label, query) !== -1 ||
      entry.paths.some((path) => indexOfRepoSearchText(path, query) !== -1)
  )
}
