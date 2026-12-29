import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import { useAppStore } from '@/store/index'
import { findTabByIdOrChatAlias } from '#shared/agent-session/view/structured-agent-session-tab'
import { showPaneWithCaret } from './moved-in-pane-caret'

const DEFERRED_REVEAL_TIMEOUT_MS = 5_000
let cancelPendingReveal: (() => void) | null = null

function trySelectRevealedTab(worktreeId: string, tabId: string, leafId?: string): boolean {
  const state = useAppStore.getState()
  const tab = findTabByIdOrChatAlias(state.unifiedTabsByWorktree[worktreeId], tabId)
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
