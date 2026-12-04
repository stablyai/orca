import { RateLimitServiceInactiveAccounts } from './service-inactive-accounts'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

export abstract class RateLimitServiceFallbackAccountUsage extends RateLimitServiceInactiveAccounts {
  /** Reads only an explicitly opted-in fallback account without selecting it. */
  async readUsageLimitFallbackAccount(
    provider: 'claude' | 'codex',
    accountId: string
  ): Promise<ProviderRateLimits | null> {
    if (this.providerUsageGate.getPolicy(provider, false, true) === 'disabled') {
      return null
    }
    const cache = provider === 'claude' ? this.inactiveClaudeCache : this.inactiveCodexCache
    if (this.isRetryAfterActive(cache.get(accountId) ?? null)) {
      return null
    }
    const controller = this.beginFetchCycle()
    try {
      if (provider === 'codex') {
        const account = this.inactiveCodexAccountsResolver?.().find((a) => a.id === accountId)
        if (!account || !this.isCurrentInactiveCodexAccount(accountId)) {
          return null
        }
        const generation = this.inactiveCodexAccountsGeneration
        const home = await account.resolveHome()
        if (home.kind === 'skip' || generation !== this.inactiveCodexAccountsGeneration) {
          return null
        }
        await this.readInactiveCodexAccount(
          account,
          home,
          generation,
          this.providerUsageFetchSignal(provider, controller.signal)
        )
        return generation === this.inactiveCodexAccountsGeneration
          ? (cache.get(accountId) ?? null)
          : null
      }
      if (!this.isClaudeOAuthUsageEnabled()) {
        return null
      }
      const account = this.inactiveClaudeAccountsResolver?.().find((a) => a.id === accountId)
      if (!account || !this.isCurrentInactiveClaudeAccount(accountId)) {
        return null
      }
      const generation = this.inactiveClaudeAccountsGeneration
      const { fetchInactiveClaudeAccountUsage } =
        await import('../providers/claude/claude-managed-account-usage')
      const before = cache.get(accountId) ?? null
      const startedAt = Date.now()
      const reading = await fetchInactiveClaudeAccountUsage(account, {
        allowUsagePanelSupplement: this.shouldAllowClaudeUsagePanelSupplement(),
        networkProxySettings: this.networkProxySettingsResolver?.(),
        rejectedTokensByHome: this.inactiveClaudeRejectedTokens,
        signal: this.claudeUsageFetchSignal(controller.signal)
      })
      if (
        generation !== this.inactiveClaudeAccountsGeneration ||
        !this.isCurrentInactiveClaudeAccount(accountId)
      ) {
        return null
      }
      const merged = this.applyInactiveClaudeFetch(
        reading,
        before,
        cache.get(accountId) ?? null,
        startedAt
      )
      cache.set(accountId, merged)
      this.pushToRenderer()
      return merged
    } finally {
      this.finishFetchCycle(controller)
    }
  }
}
