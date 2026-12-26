/**
 * A move's pause sleeps the active workspace, which clears the selection. A move that then ends
 * without committing (refused or put back) leaves that workspace here, so the window gives the
 * selection back: only to this computer's copy, only while nothing else is selected, and never to
 * a workspace the user put to sleep since. Main sends the focus only when it was in the move's scope.
 */
import { useAppStore } from '@/store'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  getActiveSidebarWorkspaceId,
  parseWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import type { WslMoveProgressEvent } from '../../../../shared/wsl-move/wsl-move-driver-types'
import { runAsAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { findFolderWorkspaceOwner } from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import { wasLastSleptByUser } from '@/lib/workspace/sleep/workspace-sleep-cause'

export function restoreWslMoveFocus(progress: WslMoveProgressEvent): void {
  const outcome = progress.result?.outcome
  const focus = progress.focusBeforePause
  if ((outcome !== 'refused' && outcome !== 'reset') || !focus) {
    return
  }
  const host = focus.activeWorkspaceExecutionHostId
  if (host && host !== LOCAL_EXECUTION_HOST_ID) {
    return
  }
  const workspaceId = getActiveSidebarWorkspaceId(focus.activeWorkspaceKey, focus.activeWorktreeId)
  if (!workspaceId || wasLastSleptByUser(workspaceId)) {
    return
  }
  const state = useAppStore.getState()
  if (
    getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId) !== null ||
    state.activeView !== 'terminal'
  ) {
    return
  }
  const scope = parseWorkspaceKey(workspaceId)
  const row =
    scope?.type === 'folder'
      ? findFolderWorkspaceOwner(state, scope.folderWorkspaceId, LOCAL_EXECUTION_HOST_ID)
      : findWorktreeById(state, workspaceId, LOCAL_EXECUTION_HOST_ID)
  if (!row) {
    return
  }
  runAsAutomaticWorkspaceOpen(() =>
    activateAndRevealWorkspace(workspaceId, {
      revealInSidebar: false,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
  )
}
