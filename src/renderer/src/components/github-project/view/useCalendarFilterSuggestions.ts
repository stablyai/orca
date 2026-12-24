import { useMemo } from 'react'
import type { RepoSlugIndexState } from '@/lib/workspace/catalog/repo-slug-index'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { githubProjectHost } from '../../../../../shared/github/projects/project-identity'

type CalendarFilterInput = {
  savedViewKey: string | null
  viewFilter?: string
  appliedQuery?: string
  host?: string
  repoIndex: RepoSlugIndexState
  selectedRepoIds: ReadonlySet<string>
}

export function useCalendarFilterSuggestions({
  savedViewKey,
  viewFilter,
  appliedQuery,
  host,
  repoIndex,
  selectedRepoIds
}: CalendarFilterInput): string[] {
  const previousFilter = useAppStoreEntry(
    'projectViewCache',
    viewFilter === undefined ? savedViewKey : null,
    (entry) => entry?.viewFilter ?? entry?.data?.selectedView.filter
  )
  const savedFilter = viewFilter ?? previousFilter
  return useMemo(() => {
    if (!savedViewKey) {
      return []
    }
    const queries = new Set<string>()
    if (savedFilter) {
      queries.add(savedFilter)
    }
    if (repoIndex.ready) {
      const slugs = repoIndex.selectedSlugs(selectedRepoIds, githubProjectHost(host))
      if (slugs.length) {
        queries.add(`repo:${slugs.join(',')}`)
      }
    }
    return [...queries].filter((query) => query !== appliedQuery)
  }, [appliedQuery, host, repoIndex, savedFilter, savedViewKey, selectedRepoIds])
}
