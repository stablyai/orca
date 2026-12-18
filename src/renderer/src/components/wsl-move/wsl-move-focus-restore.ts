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
import {
  captureWorkspaceNavigation,
  runWorkspaceFallback
} from '@/lib/workspace/activation/deferred-workspace-navigation'
import { canActivateWorktree } from '@/lib/workspace/activation/workspace-navigation-target'
import { withWorktreeActivation } from '@/lib/workspace/activation/lazy-worktree-activation'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { findFolderWorkspaceOwner } from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import { wasLastSleptByUser } from '@/lib/workspace/sleep/workspace-sleep-cause'

export function restoreWslMoveFocus(progress: WslMoveProgressEvent): (() => void) | undefined {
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
  if (!workspaceId) {
    return
  }
  const scope = parseWorkspaceKey(workspaceId)
  let cancelled = false
  const isCurrent = captureWorkspaceNavigation(() => {
    const state = useAppStore.getState()
    if (
      cancelled ||
      state.activeView !== 'terminal' ||
      state.activePendingCreationId != null ||
      getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId) !== null ||
      wasLastSleptByUser(workspaceId)
    ) {
      return false
    }
    if (scope?.type === 'folder') {
      return (
        !!findFolderWorkspaceOwner(state, scope.folderWorkspaceId, LOCAL_EXECUTION_HOST_ID) &&
        canActivateWorktree(state, { id: workspaceId, hostId: LOCAL_EXECUTION_HOST_ID })
      )
    }
    const row = findWorktreeById(state, workspaceId, LOCAL_EXECUTION_HOST_ID)
    return !!row && canActivateWorktree(state, row)
  })
  runWorkspaceFallback(isCurrent, () => {
    withWorktreeActivation(({ activateAndRevealWorkspace }) => {
      activateAndRevealWorkspace(workspaceId, {
        revealInSidebar: false,
        executionHostId: LOCAL_EXECUTION_HOST_ID
      })
    }, isCurrent)
  })
  return () => {
    cancelled = true
  }
}
