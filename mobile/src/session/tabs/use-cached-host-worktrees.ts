import {
  HOST_LIST_TARGET,
  hostWorktreeCatalogQuery,
  NO_HOST_LIST_INPUT
} from '../../host-screen/catalog/host-list-queries'
import { useHostQuery } from '../../query/host-query'
import { useRouteShown } from '../../navigation/route-shown'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { catalogDisplayRows } from '../../worktree/catalog/worktree-catalog-snapshot-client'

/**
 * The host list's workspace catalog as cached, never fetched: a session's first paint must not wait
 * behind worktree.ps. Each reader subscribes on its own, so a catalog change redraws only it, and
 * not while its screen is under another.
 */
export function useCachedHostWorktrees(hostId: string): readonly Worktree[] | undefined {
  const shown = useRouteShown()
  const { data } = useHostQuery(
    hostWorktreeCatalogQuery,
    { hostId, client: null },
    HOST_LIST_TARGET,
    NO_HOST_LIST_INPUT,
    { enabled: false, subscribed: shown }
  )
  return catalogDisplayRows(data)
}
