import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import type { createBackgroundSleepingAgentWakeDispatcher } from '@/lib/agent-session/resume/wake-sleeping-agents-in-background'

type Dispatcher = ReturnType<typeof createBackgroundSleepingAgentWakeDispatcher>

export function createLazySleepingAgentWakeDispatcher(): Dispatcher {
  let dispatcher: Dispatcher | undefined
  let disposed = false
  return {
    async request(...args) {
      if (!dispatcher) {
        const module = await loadChunkWithRetry(
          () => import('@/lib/agent-session/resume/wake-sleeping-agents-in-background'),
          { reloadKey: 'background-agent-wake', canRecover: () => !disposed }
        )
        if (disposed) {
          return false
        }
        dispatcher ??= module.createBackgroundSleepingAgentWakeDispatcher()
      }
      return (await dispatcher.request(...args)) === true
    },
    dispose() {
      disposed = true
      dispatcher?.dispose()
    }
  }
}
