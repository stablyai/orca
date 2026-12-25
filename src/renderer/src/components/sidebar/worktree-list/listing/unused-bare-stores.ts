import type { AppState } from '@/store/types'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { sameWorktreeIdSet } from '@/lib/workspace/activity/worktree-activity-state'
import { getWorkspaceMarkerWindowKey } from '@/lib/workspace/ownership/window-ownership-index'
import { getWorktreeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { WindowOwnershipLookup } from '../../../../../../shared/window-ownership/window-ownership-lookup'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../../shared/worktree/types'

type BareStoreState = Pick<
  AppState,
  'worktreesByRepo' | 'repos' | 'tabsByWorktree' | 'unifiedTabsByWorktree' | 'browserTabsByWorktree'
>

export const NO_UNUSED_BARE_STORES: ReadonlySet<string> = new Set()
const bareRowsCache = new WeakMap<AppState['worktreesByRepo'], readonly Worktree[]>()
let lastUnusedBareStores = NO_UNUSED_BARE_STORES

function bareRowsOf(worktreesByRepo: AppState['worktreesByRepo']): readonly Worktree[] {
  let rows = bareRowsCache.get(worktreesByRepo)
  if (!rows) {
    rows = getIndexedAllWorktrees(worktreesByRepo).filter((worktree) => worktree.isBare)
    bareRowsCache.set(worktreesByRepo, rows)
  }
  return rows
}

/** Host identities of bare repositories with nothing open in them: Git storage, not checkouts (#16553). */
export function selectUnusedBareStores(
  state: BareStoreState,
  ownership: WindowOwnershipLookup
): ReadonlySet<string> {
  const rows = bareRowsOf(selectWorktreesByRepo(state))
  if (rows.length === 0) {
    return NO_UNUSED_BARE_STORES
  }
  const repoMap = getIndexedRepoMap(state.repos)
  const hasOpenWork = ({ id, repoId, hostId }: Worktree): boolean =>
    [state.tabsByWorktree, state.unifiedTabsByWorktree, state.browserTabsByWorktree].some(
      (tabs) => (tabs[id]?.length ?? 0) > 0
    ) ||
    // Another window's tabs are not in this store, so its workspaces count as open.
    getWorkspaceMarkerWindowKey(
      id,
      getWorktreeExecutionHostId({ hostId }, repoMap.get(repoId)),
      ownership
    ) !== null
  const unused = new Set(rows.filter((row) => !hasOpenWork(row)).map(getWorktreeHostIdentity))
  if (!sameWorktreeIdSet(lastUnusedBareStores, unused)) {
    lastUnusedBareStores = unused
  }
  return lastUnusedBareStores
}
