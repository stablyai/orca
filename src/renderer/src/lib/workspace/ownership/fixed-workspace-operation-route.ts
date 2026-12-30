import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { isPersonWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'
import {
  teammateViewHostId,
  teammateViewOwner
} from '../../../../../shared/workspace/identity/teammate-view-owner-name'
import {
  wslMovedRepoOfLocalWorktree,
  type WslMovedProject
} from '../../../../../shared/wsl-move/wsl-moved-project'
import type { WorktreeOperationRoute } from './worktree-operation-route'

/** The projects WSL hosts took over, as far as the caller's state names them. */
export type WslMovedOwnerState = { wslMovedProjects?: readonly WslMovedProject[] }

/** A workspace whose key fixes its owner: the floating one (no host record, its files always on
 *  this machine), a viewed teammate's, owned by its view environment, or a moved project's old one. */
export function getFixedWorkspaceOperationRoute(
  worktreeId: string,
  state: WslMovedOwnerState
): WorktreeOperationRoute | null {
  return worktreeId === FLOATING_TERMINAL_WORKTREE_ID
    ? { executionHostId: LOCAL_EXECUTION_HOST_ID, runtimeEnvironmentId: null }
    : (teammateViewOperationRoute(worktreeId) ?? wslMovedOperationRoute(worktreeId, state))
}

/** A moved project's old workspace keeps its chats here; only its repo id also names the host. */
export function wslMovedOperationRoute(
  worktreeId: string,
  state: WslMovedOwnerState
): WorktreeOperationRoute | null {
  return wslMovedRepoOfLocalWorktree(state.wslMovedProjects, worktreeId)
    ? { executionHostId: LOCAL_EXECUTION_HOST_ID, runtimeEnvironmentId: null }
    : null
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
