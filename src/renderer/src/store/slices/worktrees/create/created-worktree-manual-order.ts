import {
  canonicalExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  planCreatedWorktreeManualOrder,
  type CreatedWorktreeManualOrderPlan,
  type ManualOrderSiblingRow
} from '../../../../../../shared/worktree/metadata/created-worktree-manual-order'
import type { AppState } from '../../../types'
import { selectWorktreesByRepo } from '../../../workspaces/catalog/workspace-record-fields'
import { getIndexedAllWorktrees } from '../listing/worktree-catalog-index'

/** Computes initial manualOrder for a desktop UI worktree create when Manual sort is active. */
export function planRendererCreatedWorktreeManualOrder(
  state: Pick<
    AppState,
    | 'sortBy'
    | 'worktreesByRepo'
    | 'worktreeLineageById'
    | 'activeWorktreeId'
    | 'activeWorkspaceExecutionHostId'
  >,
  args: {
    repoId: string
    executionHostId: ExecutionHostId
    isNested: boolean
    now: number
  }
): CreatedWorktreeManualOrderPlan | undefined {
  if (state.sortBy !== 'manual') {
    return undefined
  }
  if (args.isNested) {
    return { manualOrder: args.now, companionUpdates: [] }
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
      parentWorktreeId: state.worktreeLineageById[worktree.id]?.parentWorktreeId
    })
  }
  const activeHost = canonicalExecutionHostId(state.activeWorkspaceExecutionHostId) ?? 'local'
  const anchorWorktreeId = activeHost === args.executionHostId ? state.activeWorktreeId : null
  return planCreatedWorktreeManualOrder({
    siblings,
    anchorWorktreeId,
    now: args.now
  })
}
