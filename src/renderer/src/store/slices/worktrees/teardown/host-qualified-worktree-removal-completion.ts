import type { WorktreeSliceGet } from '../listing/worktree-slice-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getWorktreeOperationOwnerHostIds } from '@/lib/workspace/ownership/worktree-operation-route'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import { translate } from '@/i18n/i18n'
import { worktreeHostMatchOptions, worktreeMatchesHost } from '../listing/worktree-host-ownership'

type PreservedBranchWorktree = Pick<Worktree, 'displayName' | 'isMainWorktree'> | undefined

/** Refuse remote collisions: older hosts strip hostId and may delete a different owner; local main ships with this renderer and honors it. TODO(STA-4343): gate worktree.rm host qualification like WORKTREE_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY. */
export function refuseUnprovableRemoteHostRouting(
  get: WorktreeSliceGet,
  worktreeId: string,
  targetKind: string
): string | null {
  if (targetKind === 'local') {
    return null
  }
  if (getWorktreeOperationOwnerHostIds(get(), worktreeId).length <= 1) {
    return null
  }
  return translate(
    'auto.store.slices.workspace.cleanup.hostCollision',
    'Error: this workspace exists on multiple hosts at the same path'
  )
}

/** The row on the confirmed host only — a same-id row elsewhere must not stand in for it. */
export function findWorktreeOnConfirmedHost(
  get: WorktreeSliceGet,
  worktreeId: string,
  requiredExecutionHostId: ExecutionHostId | null
): PreservedBranchWorktree {
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  return get()
    .allWorktrees()
    .find(
      (entry) =>
        entry.id === worktreeId &&
        (!requiredExecutionHostId ||
          entry.hostId === requiredExecutionHostId ||
          worktreeMatchesHost(
            entry,
            requiredExecutionHostId,
            worktreeHostMatchOptions(get(), repoId, requiredExecutionHostId)
          ))
    )
}
