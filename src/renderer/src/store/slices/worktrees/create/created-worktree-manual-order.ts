import {
  canonicalExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getWorktreeSortLabel } from '../../../../../../shared/sidebar-list/sorting/smart-sort'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import {
  planCreatedWorktreeManualOrder,
  type ManualOrderSiblingRow
} from '../../../../../../shared/worktree/metadata/created-worktree-manual-order'
import type { AppState } from '../../../types'
import { selectWorktreesByRepo } from '../../../workspaces/catalog/workspace-record-fields'
import { getIndexedAllWorktrees } from '../listing/worktree-catalog-index'

/** Captures the active creating workspace on `executionHostId` for host-planned Manual-sort placement. */
export function resolveRendererCreatedWorktreeManualOrderAnchor(
  state: Pick<AppState, 'activeWorktreeId' | 'activeWorkspaceExecutionHostId'>,
  executionHostId: ExecutionHostId
): string | null {
  const activeHost = canonicalExecutionHostId(state.activeWorkspaceExecutionHostId) ?? 'local'
  return activeHost === executionHostId ? state.activeWorktreeId : null
}

/** Legacy fallback for paired remote hosts predating `worktree.create.manual-order-placement.v1`.
 * Only returns a single atomic `manualOrder` (never issuing split/stale companion writes). */
export function planLegacyRendererCreatedWorktreeManualOrder(
  state: Pick<AppState, 'worktreesByRepo' | 'worktreeLineageById'> &
    Partial<Pick<AppState, 'settings'>>,
  args: {
    repoId: string
    executionHostId: ExecutionHostId
    anchorWorktreeId: string | null
    isNested: boolean
    now: number
  }
): number {
  if (args.isNested) {
    return args.now
  }
  const siblings: ManualOrderSiblingRow[] = []
  for (const worktree of getIndexedAllWorktrees(selectWorktreesByRepo(state))) {
    if (worktree.repoId !== args.repoId) {
      continue
    }
    if ((canonicalExecutionHostId(worktree.hostId) ?? 'local') !== args.executionHostId) {
      continue
    }
    siblings.push({
      id: worktree.id,
      isMainWorktree: worktree.isMainWorktree,
      isPinned: worktree.isPinned,
      isArchived: worktree.isArchived,
      manualOrder: worktree.manualOrder,
      sortOrder: worktree.sortOrder,
      parentWorktreeId: state.worktreeLineageById[worktree.id]?.parentWorktreeId,
      sortLabel: getWorktreeSortLabel(worktree),
      sortIdentity: getWorktreeHostIdentity(worktree)
    })
  }
  const plan = planCreatedWorktreeManualOrder({
    siblings,
    anchorWorktreeId: args.anchorWorktreeId,
    now: args.now,
    showPinnedWorktreesInGroups: state.settings?.showPinnedWorktreesInGroups === true
  })
  return plan.companionUpdates.length === 0 ? plan.manualOrder : args.now
}
