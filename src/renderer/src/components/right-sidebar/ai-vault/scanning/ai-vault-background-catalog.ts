import { AI_VAULT_SESSION_LIMIT_STEP } from '../session-list/ai-vault-session-limit'
import { scheduleAfterInputQuiet } from '@/lib/window-activity/input-quiet-scheduler'

/** A connected host can build its first catalog before any history panel requests a list. */
export function startAiVaultBackgroundCatalog(): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout>
  const refresh = async () => {
    try {
      await window.api.aiVault.listSessions({
        executionHostScope: 'all',
        limit: AI_VAULT_SESSION_LIMIT_STEP,
        includeAntigravityIdeSessions: true
      })
    } catch (error) {
      console.debug('[ai-vault] background catalog temporarily unavailable', error)
    } finally {
      if (!stopped) {
        timer = setTimeout(() => void refresh(), 120_000)
      }
    }
  }
  const cancel = scheduleAfterInputQuiet(() => void refresh(), {
    delayMs: 3000,
    quietMs: 1000,
    idleTimeoutMs: 5000,
    maxWaitMs: 10000
  })
  return () => {
    stopped = true
    cancel()
    clearTimeout(timer)
  }
}
