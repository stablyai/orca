import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import type { observeAgentHookCompletionForNotification } from '@/components/terminal-pane/agent-completion/hook-lane/agent-hook-completion-notifications'

type Observe = typeof observeAgentHookCompletionForNotification
let observe: Observe | undefined
let pending: Promise<Observe> | undefined

// The independent IPC bridge already needs the observer synchronously for live status events.
export function registerLoadedAgentHookObserver(loaded: Observe): void {
  if (!pending) {
    observe = loaded
  }
}

export function notifyAgentHookCompletions(statuses: readonly Parameters<Observe>[0][]): void {
  if (statuses.length === 0) {
    return
  }
  const deliver = (notify: Observe): void => {
    for (const status of statuses) {
      notify(status)
    }
  }
  if (observe) {
    deliver(observe)
    return
  }
  // Replay seeds and live edges must reach the same coordinator in commit order.
  pending ??= loadChunkWithRetry(
    () =>
      import('@/components/terminal-pane/agent-completion/hook-lane/agent-hook-completion-notifications'),
    { reloadKey: 'agent-hook-completion-notifications', canRecover: () => false }
  ).then(
    (module) => (observe = module.observeAgentHookCompletionForNotification),
    (error: unknown) => {
      pending = undefined
      throw error
    }
  )
  void pending
    .then(deliver)
    .catch((error) => console.warn('[web-session-tabs-sync] post-patch bookkeeping failed:', error))
}
