import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { structuredAgentSessionHostTabId } from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import { useAppStore } from '@/store/index'
import type { PendingExplorerReveal } from '@/store/slices/editor/explorer/explorer-dir-state'
import type { UiActivateWorktreePayload } from '../../../../preload/api/window-ui/ui-activate-worktree-payload'
import { getRelativePathInsideRoot } from '@/lib/path'
import {
  captureWorkspaceSelection,
  isWorkspaceSelected
} from '@/lib/workspace/ownership/active-workspace-host'
import * as ownership from '@/lib/workspace/ownership/window-ownership-client'

import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { openMovedInBotGroupOnce } from './open-moved-in-bot-group'
import { showPaneWithCaret } from './moved-in-pane-caret'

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

const DEFERRED_REVEAL_TIMEOUT_MS = 5_000
let cancelPendingReveal: (() => void) | null = null

export function trySelectRevealedTab(worktreeId: string, tabId: string, leafId?: string): boolean {
  const state = useAppStore.getState()
  const tab = (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
    (candidate) =>
      candidate.id === tabId ||
      (candidate.contentType === 'agent-session' &&
        structuredAgentSessionHostTabId(candidate.entityId) === tabId)
  )
  if (!tab) {
    return false
  }
  if (tab.contentType === 'agent-session') {
    return activateStructuredAgentSessionTab({ worktreeId, tabId: tab.id })
  }
  state.focusGroup(worktreeId, tab.groupId)
  state.activateTab(tab.id, { worktreeId })
  if (tab.contentType === 'terminal') {
    showPaneWithCaret(tab.entityId, leafId, true)
    const { terminalLayoutsByTabId } = useAppStore.getState()
    focusTerminalTabSurface(tab.entityId, terminalLayoutsByTabId[tab.entityId]?.activeLeafId)
  } else if (tab.contentType === 'room') {
    state.setActiveTabType('agent-session', worktreeId)
  }
  return true
}

/** Select and focus a specific tab after cross-window routing (Cmd+J), waiting briefly if frames hydrate later. */
export function selectRevealedTabInWorktree(
  worktreeId: string,
  tabId: string,
  leafId?: string
): boolean {
  cancelPendingReveal?.()
  cancelPendingReveal = null
  if (trySelectRevealedTab(worktreeId, tabId, leafId)) {
    return true
  }
  const unsubscribe = useAppStore.subscribe((state) => {
    if (state.activeWorktreeId !== worktreeId) {
      cleanup()
      return
    }
    if (trySelectRevealedTab(worktreeId, tabId, leafId)) {
      cleanup()
    }
  })
  const timer = setTimeout(() => cleanup(), DEFERRED_REVEAL_TIMEOUT_MS)
  const cleanup = (): void => {
    clearTimeout(timer)
    unsubscribe()
    if (cancelPendingReveal === cleanup) {
      cancelPendingReveal = null
    }
  }
  cancelPendingReveal = cleanup
  return false
}

export function finishWorktreeActivationReveal(
  folder: { reveal?: () => void },
  request: {
    readonly worktreeId: string
    readonly executionHostId?: ExecutionHostId
    readonly tabId?: string
    readonly leafId?: string
    readonly providesInitialSurface?: boolean
  },
  activated = true
): void {
  if (activated) {
    folder.reveal?.()
  }
  if (request.tabId) {
    selectRevealedTabInWorktree(request.worktreeId, request.tabId, request.leafId)
  } else if (request.providesInitialSurface) {
    openMovedInBotGroupOnce(request.worktreeId, request.executionHostId ?? LOCAL_EXECUTION_HOST_ID)
  }
}
