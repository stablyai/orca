import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { targetChatMail } from '@/lib/agent-session/open/bot-link-item-target'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import { selectWorkspaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { findTabByIdOrChatAlias } from '#shared/agent-session/view/structured-agent-session-tab'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { WindowWorkspaceRef } from '#shared/window-ownership/window-claims'
import { getActiveWorkspaceExecutionHostId } from './active-workspace-host'
import { showPaneWithCaret } from './moved-in-pane-caret'
import { isExecutionHostForWorktree } from './qualified-worktree-execution-owner'
import { getResolvedExecutionHostIdForWorktree } from './resolved-worktree-execution-host'

const DEFERRED_REVEAL_TIMEOUT_MS = 5_000
let cancelPendingReveal: (() => void) | null = null

export function isWorkspaceSelectedForReveal(state: AppState, ref: WindowWorkspaceRef): boolean {
  const { workspaceKey, hostId } = ref
  if (state.activeWorktreeId !== workspaceKey) {
    return false
  }
  const selectedHostId =
    state.activeWorkspaceExecutionHostId ??
    getResolvedExecutionHostIdForWorktree(state, workspaceKey)
  return isExecutionHostForWorktree(state, workspaceKey, hostId, selectedHostId)
}

function trySelectRevealedTab(
  worktreeId: string,
  tabId: string,
  leafId: string | undefined,
  shouldFocus?: () => boolean,
  mailId?: string
): boolean {
  const state = useAppStore.getState()
  const tab = findTabByIdOrChatAlias(state.unifiedTabsByWorktree[worktreeId], tabId)
  if (!tab) {
    return false
  }
  if (tab.contentType === 'agent-session') {
    // Preselecting a tab behind the creation screen must not activate a chat on its host.
    if (shouldFocus && state.activeWorktreeId !== worktreeId) {
      return false
    }
    const activated = activateStructuredAgentSessionTab({ worktreeId, tabId: tab.id })
    if (activated && mailId) {
      targetChatMail(tab.entityId, mailId)
    }
    return activated
  }
  state.focusGroup(worktreeId, tab.groupId)
  state.activateTab(tab.id, { worktreeId })
  if (tab.contentType === 'terminal') {
    showPaneWithCaret(tab.entityId, leafId, true)
    const { terminalLayoutsByTabId } = useAppStore.getState()
    focusTerminalTabSurface(tab.entityId, terminalLayoutsByTabId[tab.entityId]?.activeLeafId, {
      shouldFocus
    })
  } else if (tab.contentType === 'room') {
    state.setActiveTabType('agent-session', worktreeId)
  }
  return true
}

/** Select and focus a specific tab after cross-window routing (Cmd+J), waiting briefly if frames hydrate later. */
export function selectRevealedTabInWorktree(
  worktreeId: string,
  tabId: string,
  leafId?: string,
  executionHostId?: ExecutionHostId,
  mailId?: string
): boolean {
  cancelPendingReveal?.()
  cancelPendingReveal = null
  const initial = useAppStore.getState()
  const hostId = executionHostId ?? getActiveWorkspaceExecutionHostId(initial, worktreeId)
  const workspace = hostId ? { workspaceKey: worktreeId, hostId } : null
  const isStillHere = (state: AppState): boolean =>
    workspace
      ? isWorkspaceSelectedForReveal(state, workspace)
      : state.activeWorktreeId === worktreeId
  const shouldFocus = executionHostId
    ? (): boolean => {
        const state = useAppStore.getState()
        return selectWorkspaceShown(state, worktreeId) && isStillHere(state)
      }
    : undefined
  const selected = !executionHostId || isStillHere(initial)
  if (!selected) {
    // A creation surface can cover a loaded destination while the source is still active.
    const pending = initial.activePendingCreationId
    if (
      initial.activeWorktreeId === worktreeId ||
      !pending ||
      initial.pendingWorktreeCreations[pending]?.worktreeId !== worktreeId
    ) {
      return false
    }
  }
  if (trySelectRevealedTab(worktreeId, tabId, leafId, shouldFocus, mailId)) {
    return true
  }
  if (!selected) {
    return false
  }
  const unsubscribe = useAppStore.subscribe((state) => {
    if (!isStillHere(state)) {
      cleanup()
      return
    }
    if (trySelectRevealedTab(worktreeId, tabId, leafId, shouldFocus, mailId)) {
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
