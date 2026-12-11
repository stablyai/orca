import type { RateLimitService } from '../../../../rate-limits/service/rate-limit-service'
import type { ExplicitUsageRefreshProvider } from '../../../../../shared/rpc-contract/accounts/accounts-params'

export async function refreshExplicitProviderUsage(
  rateLimits: RateLimitService | null,
  provider: ExplicitUsageRefreshProvider,
  options?: { allowMuseQuotaProbe?: boolean }
): Promise<void> {
  if (!rateLimits) {
    return
  }
  if (provider === 'claude' || provider === 'codex') {
    const state = await rateLimits.getState()
    await Promise.all(
      provider === 'claude'
        ? [
            rateLimits.refreshClaudeForTarget(state.claudeTarget, true),
            rateLimits.fetchInactiveClaudeAccountsOnOpen(false, true)
          ]
        : [
            rateLimits.refreshCodexForUser(state.codexTarget),
            rateLimits.fetchInactiveCodexAccountsOnOpen()
          ]
    )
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
    muse: () => rateLimits.refreshMuse({ allowProbe: options?.allowMuseQuotaProbe === true }),
    deepseek: () => rateLimits.refreshDeepSeek()
  }
  await byProvider[provider]()
}
