import { useAppStore } from '@/store'
import {
  resolveTerminalTabPaneIdentity,
  shouldDeferTabCompletionNotification
} from './tab-all-done-notification-gate'

type DeferredTabCompletion = {
  tabId: string
  worktreeId: string
  paneKey: string
  retry: () => void
}

const deferredByTabId = new Map<string, DeferredTabCompletion>()
let storeUnsubscribe: (() => void) | null = null
let flushing = false

function ensureStoreSubscription(): void {
  if (storeUnsubscribe !== null) {
    return
  }
  storeUnsubscribe = useAppStore.subscribe(() => {
    flushSettledDeferredTabCompletions()
  })
}

function releaseStoreSubscriptionIfEmpty(): void {
  if (deferredByTabId.size === 0 && storeUnsubscribe !== null) {
    storeUnsubscribe()
    storeUnsubscribe = null
  }
}

/**
 * Retain one eligible completion per tab while a sibling pane (e.g. a coordinator-only worker)
 * still runs in the same tab. Once the tab settles, re-dispatch through the caller so normal
 * ownership, liveness, and staleness gates still apply.
 */
export function retainDeferredTabCompletion(entry: {
  worktreeId: string
  paneKey: string
  retry: () => void
}): void {
  const identity = resolveTerminalTabPaneIdentity(entry.paneKey)
  if (!identity) {
    return
  }
  deferredByTabId.set(identity.tabId, {
    tabId: identity.tabId,
    worktreeId: entry.worktreeId,
    paneKey: entry.paneKey,
    retry: entry.retry
  })
  ensureStoreSubscription()
}

export function flushSettledDeferredTabCompletions(): void {
  if (flushing || deferredByTabId.size === 0) {
    return
  }
  flushing = true
  try {
    const state = useAppStore.getState()
    for (const [tabId, entry] of deferredByTabId) {
      const tabExists = state.tabsByWorktree?.[entry.worktreeId]?.some((tab) => tab.id === tabId)
      if (!tabExists) {
        deferredByTabId.delete(tabId)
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
      deferredByTabId.delete(tabId)
      entry.retry()
    }
  } finally {
    flushing = false
    releaseStoreSubscriptionIfEmpty()
  }
}

export function clearDeferredTabCompletionForPane(paneKey: string | null | undefined): void {
  const identity = resolveTerminalTabPaneIdentity(paneKey)
  if (!identity) {
    return
  }
  if (deferredByTabId.delete(identity.tabId)) {
    releaseStoreSubscriptionIfEmpty()
  }
}

export function resetDeferredTabCompletionsForTest(): void {
  deferredByTabId.clear()
  releaseStoreSubscriptionIfEmpty()
}
