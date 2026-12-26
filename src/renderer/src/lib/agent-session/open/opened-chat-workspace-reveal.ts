import { useAppStore } from '@/store/index'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { noteUserWorkspaceSwitch } from '../../workspace/activation/workspace-switch-user-act'
import { activateAndRevealWorktree } from '../../workspace/activation/worktree-activation'
import { activateWslMovedWorkspace } from '../../workspace/activation/wsl-moved-chat-activation'
import { selectWorkspaceShown } from '../../workspace/creation/worktree-creation-surface'
import { selectsOtherHost } from './structured-session-open-host'

/** Shows an opened chat's workspace unless it is already in front. */
export function revealOpenedChatWorkspace(
  workspace: string,
  pairedHostId: ExecutionHostId | null,
  automatic = false
): void {
  const state = useAppStore.getState()
  // A same-id twin on another host can be selected while the chat lives on this one.
  const otherHostSelected = selectsOtherHost(
    state.activeWorkspaceExecutionHostId,
    pairedHostId,
    workspace
  )
  const needsOpen = !selectWorkspaceShown(state, workspace) || otherHostSelected
  if (needsOpen && !automatic) {
    // Finding the chat outlasted the click that asked for it.
    noteUserWorkspaceSwitch(workspace)
  }
  const onPairedHost = pairedHostId !== null && pairedHostId !== LOCAL_EXECUTION_HOST_ID
  if (
    needsOpen &&
    // A moved WSL workspace is this machine's; it never stands in for a paired host's copy.
    (onPairedHost || !activateWslMovedWorkspace(workspace))
  ) {
    // A local open names its host only to move off a paired twin, as every other local open does.
    if (pairedHostId && (onPairedHost || otherHostSelected)) {
      activateAndRevealWorktree(workspace, { executionHostId: pairedHostId })
    } else {
      activateAndRevealWorktree(workspace)
    }
  }
}
