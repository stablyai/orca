import { useAppStore } from '@/store/index'
import type { PendingExplorerReveal } from '@/store/slices/editor/explorer/explorer-dir-state'
import type { UiActivateWorktreePayload } from '../../../../preload/api/window-ui/ui-activate-worktree-payload'
import { getRelativePathInsideRoot } from '@/lib/path'
import {
  captureWorkspaceSelection,
  isWorkspaceSelected
} from '@/lib/workspace/ownership/active-workspace-host'
import { selectRevealedTabInWorktree } from '@/lib/workspace/ownership/select-revealed-tab'
import * as ownership from '@/lib/workspace/ownership/window-ownership-client'

import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { openMovedInBotGroupOnce } from './open-moved-in-bot-group'

let activationId = 0
let queuedFolderReveal: PendingExplorerReveal | null = null

export function prepareFolderReveal(request: UiActivateWorktreePayload) {
  const { worktreeId, executionHostId, revealFolderPath: path } = request
  const id = ++activationId
  if (queuedFolderReveal) {
    useAppStore.getState().clearPendingExplorerReveal(queuedFolderReveal)
    queuedFolderReveal = null
  }
  if (!path || !executionHostId) {
    return { isCurrent: () => id === activationId }
  }
  const previous = captureWorkspaceSelection(useAppStore.getState())
  const owns = () =>
    id === activationId &&
    ownership.ownerWindowKeyOfWorkspace(worktreeId, executionHostId) ===
      ownership.currentWindowKey()
  return {
    isCurrent: () => owns() && isWorkspaceSelected(useAppStore.getState(), previous),
    reveal() {
      const state = useAppStore.getState()
      if (!owns() || !isWorkspaceSelected(state, { worktreeId, executionHostId })) {
        return
      }
      const row = state.getKnownWorktreeById(worktreeId, executionHostId)
      if (row && getRelativePathInsideRoot(path, row.path)) {
        state.revealInExplorer(worktreeId, path)
        const next = useAppStore.getState()
        // A synchronous subscriber may have replaced the request before the action returned.
        if (next.rightSidebarRouteRequestId === state.rightSidebarRouteRequestId + 1) {
          queuedFolderReveal = next.pendingExplorerReveal
        }
      }
    }
  }
}

export function finishWorktreeActivationReveal(
  folder: { reveal?: () => void },
  request: {
    readonly worktreeId: string
    readonly executionHostId?: ExecutionHostId
    readonly tabId?: string
    readonly leafId?: string
    readonly mailId?: string
    readonly providesInitialSurface?: boolean
  },
  activated = true
): void {
  if (activated) {
    folder.reveal?.()
  }
  if (request.tabId) {
    selectRevealedTabInWorktree(
      request.worktreeId,
      request.tabId,
      request.leafId,
      undefined,
      request.mailId
    )
  } else if (request.providesInitialSurface) {
    openMovedInBotGroupOnce(request.worktreeId, request.executionHostId ?? LOCAL_EXECUTION_HOST_ID)
  }
}
