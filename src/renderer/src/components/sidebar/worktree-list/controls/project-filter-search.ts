import { searchByNameAndPath } from '@/lib/workspace/catalog/repo-search'
import type { ProjectFilterEntry } from '#shared/sidebar-list/sections/project-filter-entries'

export function searchProjectEntries(
  entries: readonly ProjectFilterEntry[],
  rawQuery: string
): readonly ProjectFilterEntry[] {
  return searchByNameAndPath(entries, rawQuery, (entry) => ({
    names: [entry.label, ...entry.names],
    paths: entry.paths
  }))
}
