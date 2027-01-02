import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { WorktreeForceDeleteReason } from '#shared/worktree/removal/removal'
import type { Worktree } from '#shared/worktree/types'

export type WorktreeDeleteState = {
  isDeleting: boolean
  phase?: 'deleting' | 'queued'
  executionHostId?: ExecutionHostId | null
  error: string | null
  canForceDelete: boolean
  forceDeleteReason: WorktreeForceDeleteReason | null
  lockReason?: string | null
  /** The checkout the refused delete was for, so a Force Delete names the same one. */
  checkoutId?: string
  /** The removal was refused by a failed archive hook, so "Delete anyway" is offered (#19334). */
  canWaiveArchiveHook?: boolean
  /** Refused because the workspace is inside this offline distro, so only Remove from Orca is offered. */
  wslOfflineDistro?: string
}

export type WorktreeDeleteStateTarget = Pick<Worktree, 'id' | 'hostId'>

/** True once the row's own removal has started; a queued row still owns its terminals and may stay. */
export function hasWorktreeTeardownStarted(
  states: Readonly<Record<string, WorktreeDeleteState>>,
  worktreeId: string,
  executionHostId?: ExecutionHostId
): boolean {
  const deleteState =
    (executionHostId
      ? states?.[composeWorktreeHostIdentity(executionHostId, worktreeId)]
      : undefined) ?? states?.[worktreeId]
  return (
    deleteState?.isDeleting === true &&
    deleteState.phase !== 'queued' &&
    (!deleteState.executionHostId || deleteState.executionHostId === executionHostId)
  )
}
