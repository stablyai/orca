import type { RateLimitService } from '../../../../rate-limits/service/rate-limit-service'
import type { ExplicitUsageRefreshProvider } from '../../../../../shared/rpc-contract/accounts/accounts-params'
import { withTimeout } from '../../../../../shared/concurrency/promise-timeout-fallback'

const STALE_USAGE_WAIT_MS = 10_000
const EXPLICIT_CLAUDE_RPC_BUDGET_MS = 25_000

export async function refreshExplicitProviderUsage(
  rateLimits: RateLimitService | null,
  provider: ExplicitUsageRefreshProvider
): Promise<void> {
  if (!rateLimits) {
    return
  }
  if (provider === 'claude') {
    const startedAt = Date.now()
    const state = await rateLimits.getState()
    await rateLimits.refreshClaudeForTarget(state.claudeTarget, true)
    // Keep remote explicit refreshes within the 30s RPC timeout while paced inactive reads stream.
    const remaining = Math.min(
      STALE_USAGE_WAIT_MS,
      Math.max(0, EXPLICIT_CLAUDE_RPC_BUDGET_MS - (Date.now() - startedAt))
    )
    const inactive = rateLimits.fetchInactiveClaudeAccountsOnOpen(false, true)
    if (remaining > 0) {
      await withTimeout(inactive, remaining, undefined)
    } else {
      void inactive.catch(() => {})
    }
    return
  }
  if (provider === 'codex') {
    const state = await rateLimits.getState()
    await Promise.all([
      rateLimits.refreshCodexForUser(state.codexTarget),
      rateLimits.fetchInactiveCodexAccountsOnOpen()
    ])
    return
  }
  const byProvider: Record<
    Exclude<ExplicitUsageRefreshProvider, 'claude' | 'codex'>,
    () => Promise<unknown>
  > = {
    antigravity: async () => {
      await rateLimits.refreshAntigravity({ allowDisabled: false })
      void rateLimits.fetchInactiveAntigravityAccountsOnOpen(true).catch(() => {})
    },
    kimi: () => rateLimits.refreshKimi(),
    grok: () => rateLimits.refreshGrok(),
    cursor: () => rateLimits.refreshCursor(),
    copilot: () => rateLimits.refreshCopilot(),
    'opencode-go': () => rateLimits.refreshOpenCodeGo(),
    zcode: () => rateLimits.refreshZcode(),
    'mistral-vibe': () => rateLimits.refreshMistralVibe(),
    deepseek: () => rateLimits.refreshDeepSeek()
  }
  await byProvider[provider]()
}
