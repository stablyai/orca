import { settleWithinMs } from './quit-teardown-deadline'

// Config deletion is best effort, not durable state.
const GROK_HOOK_CLEANUP_DEADLINE_MS = 2_000

export function cleanUpGrokHooksOnWindows(): Promise<void> {
  // Windows bare hook paths lack POSIX ORCA_PANE_KEY guards, so remove Grok hooks on quit; bound cleanup because GROK_HOME can be a stalled network mount.
  if (process.platform !== 'win32') {
    return Promise.resolve()
  }
  return settleWithinMs(
    import('../../agent-hooks/installation/managed-agent-hook-controls').then(
      ({ removeManagedAgentHooksAsync }) => removeManagedAgentHooksAsync({ agents: ['grok'] })
    ),
    GROK_HOOK_CLEANUP_DEADLINE_MS
  ).then((settled) => {
    if (settled.outcome === 'timed-out') {
      console.warn('[agent-hooks] Grok hook cleanup on quit timed out')
      return
    }
    if (settled.outcome === 'failed') {
      console.warn('[agent-hooks] Grok hook cleanup on quit failed:', settled.error)
      return
    }
    // Removal failures can be fulfilled status results; inspect their detail too.
    for (const status of settled.value.filter((entry) => entry.detail)) {
      console.warn(`[agent-hooks] ${status.agent} hook cleanup on quit: ${status.detail}`)
    }
  })
}
