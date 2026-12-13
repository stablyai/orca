import type { RateLimitService } from '../../../../rate-limits/service/rate-limit-service'
import type {
  ExplicitUsageRefreshProvider
} from '../../../../../shared/rpc-contract/accounts/accounts-params'

export type ExplicitUsageRefresher = () => Promise<unknown>

/** One refresh per non-Claude/Codex provider; paired clients pick a row and dispatch through it. */
export function providerUsageRefreshers(
  rateLimits: RateLimitService | null
): Record<Exclude<ExplicitUsageRefreshProvider, 'claude' | 'codex'>, ExplicitUsageRefresher> {
  return {
    antigravity: async () => {
      if (!rateLimits) {
        return
      }
      await rateLimits.refreshAntigravity({ allowDisabled: false })
      void rateLimits.fetchInactiveAntigravityAccountsOnOpen(true).catch(() => {})
    },
    kimi: () => rateLimits?.refreshKimi() ?? Promise.resolve(),
    grok: () => rateLimits?.refreshGrok() ?? Promise.resolve(),
    cursor: () => rateLimits?.refreshCursor() ?? Promise.resolve(),
    copilot: () => rateLimits?.refreshCopilot() ?? Promise.resolve(),
    'opencode-go': () => rateLimits?.refreshOpenCodeGo() ?? Promise.resolve(),
    zcode: () => rateLimits?.refreshZcode() ?? Promise.resolve(),
    deepseek: () => rateLimits?.refreshDeepSeek() ?? Promise.resolve(),
    codebuddy: () => rateLimits?.refreshCodebuddy() ?? Promise.resolve()
  }
}
