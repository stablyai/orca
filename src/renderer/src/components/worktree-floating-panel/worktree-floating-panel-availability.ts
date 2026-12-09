import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import { mirroredRuntimeEnvironmentIdForWorkspace } from '@/runtime/web-session-tabs-sync/workspace-selection/mirrored-workspace-owner'

type AvailabilityState = Parameters<typeof mirroredRuntimeEnvironmentIdForWorkspace>[0]

/** A paired workspace's layout belongs to another runtime, which may not know floating groups. */
export function canOfferWorktreeFloatingPanel(
  state: AvailabilityState,
  worktreeId: string
): boolean {
  return (
    worktreeId !== FLOATING_TERMINAL_WORKTREE_ID &&
    mirroredRuntimeEnvironmentIdForWorkspace(state, worktreeId) === null
  )
}
