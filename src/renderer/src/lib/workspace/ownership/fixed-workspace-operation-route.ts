import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { isPersonWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'
import {
  teammateViewHostId,
  teammateViewOwner
} from '../../../../../shared/workspace/identity/teammate-view-owner-name'
import type { WorktreeOperationRoute } from './worktree-operation-route'

/** A workspace whose key fixes its owner: the floating one (no host record, its files always on
 *  this machine), or a viewed teammate's, owned by its view environment. */
export function getFixedWorkspaceOperationRoute(worktreeId: string): WorktreeOperationRoute | null {
  return worktreeId === FLOATING_TERMINAL_WORKTREE_ID
    ? { executionHostId: LOCAL_EXECUTION_HOST_ID, runtimeEnvironmentId: null }
    : teammateViewOperationRoute(worktreeId)
}

/** A viewed teammate's workspace runs on its view environment, whatever host a caller names. */
export function teammateViewOperationRoute(worktreeId: string): WorktreeOperationRoute | null {
  return isPersonWorkspaceKey(worktreeId)
    ? {
        executionHostId: teammateViewHostId(worktreeId),
        runtimeEnvironmentId: teammateViewOwner(worktreeId)
      }
    : null
}
