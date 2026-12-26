import { useMemo } from 'react'
import { resolveActivityScopeRepoIds } from '@/components/activity/thread-list/activity-scope-filter'
import { useStartPageDrafts } from '@/components/start-page/start-page-drafts'
import type { StartPageState } from '@/store/slices/ui/start-page-state'
import { useRepoMap } from '@/store/repos/use-repository-catalog'
import { useAppStoreKey } from '@/store/use-app-store-keys'

/** The drafts a list shows: a project filter leaves out other projects' and those without a project. */
export function useListedDrafts(filtered = true): readonly StartPageState[] {
  const drafts = useStartPageDrafts()
  const filterRepoIds = useAppStoreKey('filterRepoIds')
  const repoMap = useRepoMap()
  return useMemo(() => {
    const repoIds = filtered ? resolveActivityScopeRepoIds(filterRepoIds, repoMap) : []
    return repoIds.length === 0
      ? drafts
      : drafts.filter(
          ({ draft: { projectGroupId, repoId } }) =>
            projectGroupId === null && repoId !== null && repoIds.includes(repoId)
        )
  }, [drafts, filtered, filterRepoIds, repoMap])
}
