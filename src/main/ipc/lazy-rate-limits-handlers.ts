import { RATE_LIMIT_IPC_CHANNELS } from '#shared/backend/backend-limits-ipc-channels'
import type { Store } from '../persistence/loading-store/store'
import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import type { CodexAccountService } from '../codex-accounts/service'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { registerLazyIpcHandleGroup } from './lazy-ipc-handle-group'

export function registerLazyRateLimitHandlers(
  rateLimits: RateLimitService,
  codexAccounts: CodexAccountService,
  getSettings: () => GlobalSettings,
  store?: Store
): void {
  if (store) {
    registerLazyIpcHandleGroup(
      ['rateLimits:watchGeminiApp', 'rateLimits:unwatchGeminiApp', 'rateLimits:readGeminiAppUsage'],
      async (ipc) => {
        const { registerGeminiAppMonitor } = await import('./accounts/gemini-app-monitor')
        registerGeminiAppMonitor(ipc, store)
      }
    )
  }
  registerLazyIpcHandleGroup(RATE_LIMIT_IPC_CHANNELS, async (ipc) => {
    const { registerRateLimitHandlers } = await import('./rate-limits')
    registerRateLimitHandlers(rateLimits, codexAccounts, getSettings, ipc)
  })
}
