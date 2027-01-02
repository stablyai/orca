import type { AppState } from '@/store/types'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { selectKnownWorktreeById } from '@/store/workspaces/selection/known-worktree-selection'
import { withoutCompanionCheckouts } from '#shared/worktree/visibility/companion-checkouts'
import { findFirstIndexedWorktree } from './worktree-runtime-owner-index'

/** A multi-repo workspace's checkouts can be listed while the sidebar still hides them. */
export function isWorkspaceOfItsOwn(
  state: AppState,
  worktreeId: string,
  placementWorkspaceId: string
): boolean {
  const checkout = findFirstIndexedWorktree(selectWorktreesByRepo(state), worktreeId)
  const placement = selectKnownWorktreeById(state, placementWorkspaceId)
  return Boolean(
    checkout && (!placement || withoutCompanionCheckouts([placement, checkout]).includes(checkout))
  )
}
