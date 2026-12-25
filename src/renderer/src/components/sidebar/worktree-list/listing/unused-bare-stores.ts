import type { AppState } from '@/store/types'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { SEAM_TAB_MAP_FIELDS } from '@/store/workspace-layout/seam-record-fields'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { getAgentStatusEpochNow } from '@/lib/agent-status/evidence/agent-status-epoch-clock'
import {
  createLiveAgentWorktreeIdsSelector,
  sameWorktreeIdSet
} from '@/lib/workspace/activity/worktree-activity-state'
import { splitWindowsElsewhere } from '@/lib/workspace/ownership/window-ownership-client'
import { getWorkspaceMarkerWindowKey } from '@/lib/workspace/ownership/window-ownership-index'
import { getWorktreeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { WindowOwnershipLookup } from '../../../../../../shared/window-ownership/window-ownership-lookup'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getVisibleWorktreeTerminalActivityTabs } from './visible-worktree-activity-inputs'

const SEAM_BROWSER_TAB_FIELDS = ['browserTabsByWorktree'] as const
export const UNUSED_BARE_STORE_FIELDS = [
  'worktreesByRepo',
  'repos',
  ...SEAM_TAB_MAP_FIELDS,
  ...SEAM_BROWSER_TAB_FIELDS,
  'agentStatusEpoch',
  'agentStatusByPaneKey'
] as const
type BareStoreState = Pick<AppState, (typeof UNUSED_BARE_STORE_FIELDS)[number]>

export const NO_UNUSED_BARE_STORES: ReadonlySet<string> = new Set()
const bareRowsCache = new WeakMap<AppState['worktreesByRepo'], readonly Worktree[]>()
const selectLiveAgentWorktreeIds = createLiveAgentWorktreeIdsSelector()
let lastUnusedBareStores = NO_UNUSED_BARE_STORES

function bareRowsOf(worktreesByRepo: AppState['worktreesByRepo']): readonly Worktree[] {
  let rows = bareRowsCache.get(worktreesByRepo)
  if (!rows) {
    rows = getIndexedAllWorktrees(worktreesByRepo).filter((worktree) => worktree.isBare)
    bareRowsCache.set(worktreesByRepo, rows)
  }
  return rows
}

/** Host identities of bare repositories that are not pinned and have nothing open, running or unread in them: Git storage, not checkouts (#16553). */
export function selectUnusedBareStores(
  state: BareStoreState,
  ownership: WindowOwnershipLookup
): ReadonlySet<string> {
  const rows = bareRowsOf(selectWorktreesByRepo(state))
  if (rows.length === 0) {
    return NO_UNUSED_BARE_STORES
  }
  const repoMap = getIndexedRepoMap(state.repos)
  const liveAgentWorktreeIds = selectLiveAgentWorktreeIds(
    state,
    getVisibleWorktreeTerminalActivityTabs(state.tabsByWorktree),
    getAgentStatusEpochNow(state.agentStatusEpoch)
  )
  const hasOpenWork = ({ id, repoId, hostId, isUnread, isPinned }: Worktree): boolean => {
    const executionHostId = getWorktreeExecutionHostId({ hostId }, repoMap.get(repoId))
    return (
      isUnread ||
      isPinned ||
      [state.tabsByWorktree, state.unifiedTabsByWorktree, state.browserTabsByWorktree].some(
        (tabs) => (tabs[id]?.length ?? 0) > 0
      ) ||
      liveAgentWorktreeIds.has(id) ||
      // Another window's tabs are not in this store, so its workspaces and popped-out tabs count as open.
      getWorkspaceMarkerWindowKey(id, executionHostId, ownership) !== null ||
      splitWindowsElsewhere(id, executionHostId, ownership.snapshot).length > 0
    )
  }
  const unused = new Set(rows.filter((row) => !hasOpenWork(row)).map(getWorktreeHostIdentity))
  if (!sameWorktreeIdSet(lastUnusedBareStores, unused)) {
    lastUnusedBareStores = unused
  }
  return lastUnusedBareStores
}
