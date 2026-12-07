import { useAppStore } from '@/store'
import {
  resolveTerminalTabPaneIdentity,
  shouldDeferTabCompletionNotification
} from './tab-all-done-notification-gate'

type DeferredTabCompletion = {
  groupKey: string
  terminalTabId: string | null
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
} {
  const identity = resolveTerminalTabPaneIdentity(paneKey)
  if (identity) {
    return { groupKey: `tab:${identity.tabId}`, terminalTabId: identity.tabId }
  }
  return { groupKey: `pane:${paneKey}`, terminalTabId: null }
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
  if (entry.terminalTabId !== null) {
    return (
      state.tabsByWorktree?.[entry.worktreeId]?.some((tab) => tab.id === entry.terminalTabId) ===
      true
    )
  }
  if (state.agentStatusByPaneKey.has(entry.paneKey)) {
    return true
  }
  const unifiedTabs = state.unifiedTabsByWorktree?.[entry.worktreeId]
  return Array.isArray(unifiedTabs) && unifiedTabs.length > 0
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
  const { groupKey, terminalTabId } = resolveDeferredGroupKey(entry.paneKey)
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
    worktreeId: entry.worktreeId,
    paneKey: entry.paneKey,
    retry: entry.retry
  })
  ensureStoreSubscription()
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
        if (!entrySurfaceStillExists(state, entry)) {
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
