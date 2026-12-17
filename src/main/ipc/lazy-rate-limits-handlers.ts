import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import type { CodexAccountService } from '../codex-accounts/service'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { registerLazyIpcHandleGroup } from './lazy-ipc-handle-group'

const RATE_LIMIT_IPC_CHANNELS = [
  'rateLimits:get',
  'rateLimits:getReadings',
  'rateLimits:refresh',
  'rateLimits:refreshOnOwnerReturn',
  'rateLimits:refreshCodexForTarget',
  'rateLimits:consumeCodexResetCredit',
  'rateLimits:useClaudeResetGrant',
  'rateLimits:refreshClaudeForTarget',
  'rateLimits:fetchInactiveClaudeAccounts',
  'rateLimits:fetchInactiveCodexAccounts',
  'rateLimits:fetchInactiveAntigravityAccounts',
  'rateLimits:refreshGrok',
  'rateLimits:refreshKimi',
  'rateLimits:refreshCursor',
  'rateLimits:refreshCopilot',
  'rateLimits:refreshOpenCodeGo',
  'rateLimits:refreshZcode',
  'rateLimits:refreshDeepSeek',
  'rateLimits:refreshAntigravity',
  'rateLimits:readUsageForRuntimeTarget',
  'rateLimits:readAntigravityUsageForTarget'
] as const

export function registerLazyRateLimitHandlers(
  loadRateLimits: () => Promise<RateLimitService>,
  loadCodexAccounts: () => Promise<CodexAccountService>,
  getSettings: () => GlobalSettings
): void {
  registerLazyIpcHandleGroup(RATE_LIMIT_IPC_CHANNELS, async (ipc) => {
    const [{ registerRateLimitHandlers }, rateLimits, codexAccounts] = await Promise.all([
      import('./rate-limits'),
      loadRateLimits(),
      loadCodexAccounts()
    ])
    registerRateLimitHandlers(rateLimits, codexAccounts, getSettings, ipc)
  })
}
