import type { HiddenProjects } from '../../../../../../shared/project/catalog/hidden-projects'
import { isWorktreeHidden } from '../../../../../../shared/worktree/visibility/hidden-worktrees'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { PendingSidebarWorktreeReveal } from '@/store/slices/ui/ui-slice-contract-core'

/**
 * A hidden workspace's or project's rows never render, so waiting for one would hold the request
 * until unhide. A request without a host matches every copy of the id, and one hidden copy must not
 * drop the reveal of a listed copy that has not rendered yet, so every match has to be hidden.
 */
export function isRevealTargetHidden(
  worktrees: readonly Pick<Worktree, 'id' | 'hostId' | 'repoId' | 'hiddenAt'>[],
  hiddenProjects: HiddenProjects,
  request: Pick<PendingSidebarWorktreeReveal, 'worktreeId' | 'executionHostId'>
): boolean {
  const targets = worktrees.filter(
    (worktree) =>
      worktree.id === request.worktreeId &&
      (!request.executionHostId || !worktree.hostId || worktree.hostId === request.executionHostId)
  )
  return (
    targets.length > 0 &&
    targets.every(
      (target) =>
        isWorktreeHidden(target) ||
        hiddenProjects.isRowHidden({
          repoId: target.repoId,
          hostId: target.hostId ?? request.executionHostId
        })
    )
  )
}
