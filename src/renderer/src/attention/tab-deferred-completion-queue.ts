import { useAppStore } from '@/store'
import { isFreshNonDoneAgentStatus } from '../../../shared/agent-status/contracts/agent-status-freshness'
import { isAgentStatusHeldOpenByChildWork } from '../../../shared/agent-status/lifecycle/agent-lead-status-fold'
import { chatPaneKeySessionId } from '../../../shared/agent-session/view/chat-pane-address'
import {
  findTabByChatPaneKey,
  isStructuredTab
} from '../../../shared/agent-session/view/structured-agent-session-tab'
import {
  resolveTerminalTabPaneIdentity,
  shouldDeferTabCompletionNotification
} from './tab-all-done-notification-gate'

type DeferredTabCompletion = {
  groupKey: string
  terminalTabId: string | null
  chatSessionId: string | null
  worktreeId: string
  paneKey: string
  retry: () => boolean
}

// Keep every eligible deferred completion for a tab/chat group (insertion order = oldest -> newest)
// so closing the latest split pane falls back to an earlier eligible completion instead of dropping it.
const deferredByGroupKey = new Map<string, Map<string, DeferredTabCompletion>>()
let storeUnsubscribe: (() => void) | null = null
let flushing = false

function resolveDeferredGroupKey(paneKey: string): {
  groupKey: string
  terminalTabId: string | null
  chatSessionId: string | null
} {
  const chatSessionId = chatPaneKeySessionId(paneKey)
  if (chatSessionId !== null) {
    return { groupKey: `chat:${chatSessionId}`, terminalTabId: null, chatSessionId }
  }
  const identity = resolveTerminalTabPaneIdentity(paneKey)
  if (identity) {
    return { groupKey: `tab:${identity.tabId}`, terminalTabId: identity.tabId, chatSessionId: null }
  }
  return { groupKey: `pane:${paneKey}`, terminalTabId: null, chatSessionId: null }
}

function ensureStoreSubscription(): void {
  if (storeUnsubscribe !== null) {
    return
  }
  storeUnsubscribe = useAppStore.subscribe(() => {
    flushSettledDeferredTabCompletions()
  })
}

function releaseStoreSubscriptionIfEmpty(): void {
  if (deferredByGroupKey.size === 0 && storeUnsubscribe !== null) {
    storeUnsubscribe()
    storeUnsubscribe = null
  }
}

function entrySurfaceStillExists(
  state: ReturnType<typeof useAppStore.getState>,
  entry: DeferredTabCompletion
): boolean {
  if (entry.chatSessionId !== null) {
    const structuredTabs = (state.unifiedTabsByWorktree?.[entry.worktreeId] ?? []).filter(
      isStructuredTab
    )
    if (findTabByChatPaneKey(structuredTabs, entry.paneKey) !== null) {
      return true
    }
    return state.agentStatusByPaneKey.has(entry.paneKey)
  }
  if (entry.terminalTabId !== null) {
    return (
      state.tabsByWorktree?.[entry.worktreeId]?.some((tab) => tab.id === entry.terminalTabId) ===
      true
    )
  }
  return state.agentStatusByPaneKey.has(entry.paneKey)
}

/**
 * Retain eligible completions for a tab or chat while a sibling pane or orchestrated child worker
 * still runs. Once all work for the tab settles, retry newest-first through the caller so normal
 * ownership, liveness, and staleness gates still apply; a rejected split falls back to earlier ones.
 */
export function retainDeferredTabCompletion(entry: {
  worktreeId: string
  paneKey: string
  retry: () => boolean
}): void {
  if (!entry.paneKey) {
    return
  }
  const { groupKey, terminalTabId, chatSessionId } = resolveDeferredGroupKey(entry.paneKey)
  let candidates = deferredByGroupKey.get(groupKey)
  if (!candidates) {
    candidates = new Map()
    deferredByGroupKey.set(groupKey, candidates)
  }
  // Delete before re-inserting so updated completions for the same pane move to the newest slot.
  candidates.delete(entry.paneKey)
  candidates.set(entry.paneKey, {
    groupKey,
    terminalTabId,
    chatSessionId,
    worktreeId: entry.worktreeId,
    paneKey: entry.paneKey,
    retry: entry.retry
  })
  ensureStoreSubscription()
}

export function hasDeferredPaneStartedNewTurn(
  state: ReturnType<typeof useAppStore.getState>,
  paneKey: string
): boolean {
  const row = state.agentStatusByPaneKey.get(paneKey)
  return (
    row !== undefined &&
    row.state === 'working' &&
    isFreshNonDoneAgentStatus(row) &&
    !isAgentStatusHeldOpenByChildWork(row)
  )
}

export function flushSettledDeferredTabCompletions(): void {
  if (flushing || deferredByGroupKey.size === 0) {
    return
  }
  flushing = true
  try {
    const state = useAppStore.getState()
    for (const [groupKey, candidates] of deferredByGroupKey.entries()) {
      const ordered = [...candidates.values()].toReversed()
      let delivered = false
      for (const entry of ordered) {
        if (
          !entrySurfaceStillExists(state, entry) ||
          hasDeferredPaneStartedNewTurn(state, entry.paneKey)
        ) {
          candidates.delete(entry.paneKey)
          continue
        }
        if (
          shouldDeferTabCompletionNotification(state, {
            worktreeId: entry.worktreeId,
            paneKey: entry.paneKey,
            source: 'agent-task-complete',
            agentState: 'done'
          })
        ) {
          continue
        }
        candidates.delete(entry.paneKey)
        if (entry.retry()) {
          delivered = true
          break
        }
      }
      if (delivered || candidates.size === 0) {
        deferredByGroupKey.delete(groupKey)
      }
    }
  } finally {
    flushing = false
    releaseStoreSubscriptionIfEmpty()
  }
}

export function clearDeferredTabCompletionForPane(paneKey: string | null | undefined): void {
  if (!paneKey) {
    return
  }
  const { groupKey } = resolveDeferredGroupKey(paneKey)
  if (deferredByGroupKey.delete(groupKey)) {
    releaseStoreSubscriptionIfEmpty()
  }
}

export function resetDeferredTabCompletionsForTest(): void {
  deferredByGroupKey.clear()
  releaseStoreSubscriptionIfEmpty()
}
