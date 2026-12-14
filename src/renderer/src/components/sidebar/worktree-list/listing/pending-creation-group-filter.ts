import type { AppState } from '@/store/types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { PendingCreationRef } from '../../../../../../shared/sidebar-list/row-types'
import {
  createHostMatchingRepoOf,
  projectGroupIdOfPendingCreation
} from '../../../../../../shared/sidebar-list/feed/sidebar-feed-index'
import { filterPendingCreationRefsForGroupFilter } from '../../../../../../shared/workspace-view/project-group-filter'
import {
  toPendingCreationRefs,
  withPendingCreationExecutionHosts
} from './pending-worktree-creation-keys'

/** Pending creation refs that still pass the active group selection. */
export function filterDesktopPendingCreationsForGroupFilter(args: {
  pendingCreationKeys: readonly string[]
  pendingWorktreeCreations: AppState['pendingWorktreeCreations'] | undefined
  filterProjectGroupIds: readonly string[]
  repos: readonly Repo[]
  repoMap: ReadonlyMap<string, Repo>
}): readonly PendingCreationRef[] {
  const repoOf = createHostMatchingRepoOf(args.repos, args.repoMap)
  return filterPendingCreationRefsForGroupFilter(
    withPendingCreationExecutionHosts(
      toPendingCreationRefs(args.pendingCreationKeys),
      args.pendingWorktreeCreations
    ),
    args.filterProjectGroupIds,
    (ref) => projectGroupIdOfPendingCreation(ref, { repoMap: args.repoMap, repoOf })
  )
}
