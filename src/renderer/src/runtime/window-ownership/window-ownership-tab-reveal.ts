import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { useAppStore } from '@/store/index'

const DEFERRED_REVEAL_TIMEOUT_MS = 5_000
let cancelPendingReveal: (() => void) | null = null

function trySelectRevealedTab(worktreeId: string, tabId: string): boolean {
  const state = useAppStore.getState()
  const tab = (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
    (candidate) => candidate.id === tabId
  )
  if (!tab) {
    return false
  }
  if (tab.contentType === 'agent-session') {
    return activateStructuredAgentSessionTab({ worktreeId, tabId })
  }
  state.focusGroup(worktreeId, tab.groupId)
  state.activateTab(tab.id, { worktreeId })
  if (tab.contentType === 'terminal') {
    const activeLeafId = state.terminalLayoutsByTabId[tab.entityId]?.activeLeafId ?? null
    focusTerminalTabSurface(tab.entityId, activeLeafId)
  } else if (tab.contentType === 'room') {
    state.setActiveTabType('agent-session', worktreeId)
  }
  return true
}

/** Select and focus a specific tab after cross-window routing (Cmd+J, S10), waiting briefly if frames hydrate later. */
export function selectRevealedTabInWorktree(worktreeId: string, tabId: string): boolean {
  cancelPendingReveal?.()
  cancelPendingReveal = null
  if (trySelectRevealedTab(worktreeId, tabId)) {
    return true
  }
  const unsubscribe = useAppStore.subscribe((state) => {
    if (state.activeWorktreeId !== worktreeId) {
      cleanup()
      return
    }
    if (trySelectRevealedTab(worktreeId, tabId)) {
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
