import { useMemo, useSyncExternalStore } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { projectViewSourceScope } from '@/store/github/cache/cache-identity'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { GitHubProjectTable } from '../../../../../shared/github/projects/project-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { recomputeOn } from '@/lib/recompute-on'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

const noopSnapshot = () => 0
/** Overlay current task records on rows at read; unchanged rows keep their identity. */
export function useGitHubTaskItems(items: readonly GitHubWorkItem[]): GitHubWorkItem[] {
  const cache = useAppStoreKey('githubTaskCache')
  const snapshot = useMemo(() => {
    let current: GitHubWorkItem[] = [...items]
    return () => {
      const next = items.map((item) => cache?.projectItem(item) ?? item)
      if (next.some((item, index) => item !== current[index])) {
        current = next
      }
      return current
    }
  }, [cache, items])
  return useSyncExternalStore(cache?.subscribe ?? subscribeToNothing, snapshot, snapshot)
}

export function useGitHubTaskProjectTable(
  table: GitHubProjectTable | null,
  target: RuntimeClientTarget
): GitHubProjectTable | null {
  const cache = useAppStoreKey('githubTaskCache')
  const revision = useSyncExternalStore(
    cache?.subscribe ?? subscribeToNothing,
    cache?.snapshot ?? noopSnapshot,
    cache?.snapshot ?? noopSnapshot
  )
  const scope = projectViewSourceScope(target)
  return useMemo(
    () =>
      recomputeOn([revision], () => (table && cache ? cache.projectTable(table, scope) : table)),
    [cache, table, scope, revision]
  )
}
