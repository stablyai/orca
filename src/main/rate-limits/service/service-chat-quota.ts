import { RateLimitServiceInactiveAccounts } from './service-inactive-accounts'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

type ChatQuotaTarget = {
  id: string
  accountId: string | null
  key: string
  home: string
  isCurrent: () => boolean
  cachedReading: () => ProviderRateLimits | null
}

const CHAT_QUOTA_ATTEMPTS = 3
const CHAT_QUOTA_BACKOFF_MS = 60_000

export abstract class RateLimitServiceChatQuota extends RateLimitServiceInactiveAccounts {
  private readonly chatCodexReads = new Map<
    string,
    { key: string; at: number; count: number; reading: ProviderRateLimits | null }
  >()
  private readonly pendingChatCodexReads = new Map<string, ChatQuotaTarget & { count: number }>()
  private readingChatCodexId: string | null = null

  readInactiveCodexUsage(accountId: string): ProviderRateLimits | null {
    return this.inactiveCodexCache.get(accountId) ?? null
  }

  readScopedCodexUsage(id: string, key: string): ProviderRateLimits | null {
    const last = this.chatCodexReads.get(id)
    return last?.key === key ? last.reading : null
  }

  requestScopedCodexUsage(
    target: ChatQuotaTarget,
    since: number,
    notWithinMs = CHAT_QUOTA_BACKOFF_MS
  ): boolean {
    if (
      this.publicationStopped ||
      this.readingChatCodexId === target.id ||
      this.pendingChatCodexReads.has(target.id)
    ) {
      return false
    }
    const last = this.chatCodexReads.get(target.id)
    const now = Date.now()
    // A reset that has yet to happen cannot start a new retry budget.
    const cutoff = since > now ? (last?.at ?? now) : since
    const count = last?.key === target.key && last.at >= cutoff ? last.count : 0
    if (
      count >= CHAT_QUOTA_ATTEMPTS ||
      this.isRetryAfterActive(target.cachedReading()) ||
      (last?.key === target.key &&
        (this.isRetryAfterActive(last.reading) ||
          now - last.at <
            Math.max(notWithinMs, CHAT_QUOTA_BACKOFF_MS * 2 ** Math.max(0, count - 1))))
    ) {
      return false
    }
    this.pendingChatCodexReads.set(target.id, { ...target, count: count + 1 })
    if (this.readingChatCodexId === null) {
      void this.drainChatCodexReads()
    }
    return true
  }

  private async drainChatCodexReads(): Promise<void> {
    try {
      // New asks join the tail even when an earlier account has another attempt left.
      for (const target of this.pendingChatCodexReads.values()) {
        this.pendingChatCodexReads.delete(target.id)
        if (
          this.publicationStopped ||
          !target.isCurrent() ||
          this.isRetryAfterActive(target.cachedReading())
        ) {
          continue
        }
        this.readingChatCodexId = target.id
        const attempt = { key: target.key, at: Date.now(), count: target.count, reading: null }
        this.chatCodexReads.set(target.id, attempt)
        await this.runWithFetchAbortSignal(async (signal) => {
          const { fetchCodexBackendOnlyUsage } =
            await import('../providers/codex/codex-backend-only-usage')
          if (signal.aborted) {
            return
          }
          const reading = await fetchCodexBackendOnlyUsage({
            codexHomePath: target.home,
            readingAccount: { accountId: target.accountId, runtime: 'host', wslDistro: null },
            networkProxySettings: this.networkProxySettingsResolver?.(),
            signal
          })
          if (
            !signal.aborted &&
            target.isCurrent() &&
            this.chatCodexReads.get(target.id) === attempt
          ) {
            this.chatCodexReads.set(target.id, { ...attempt, reading })
          }
        }).catch(() => {})
      }
    } finally {
      this.readingChatCodexId = null
    }
  }

  /** When an automatic read of each provider was last admitted, and which account's reading
   *  source the service held then; it counts only for that account. */
  private readonly automaticReadingAt: Partial<
    Record<
      'claude' | 'codex',
      { at: number; source: { home: string; provenance: string } | undefined }
    >
  > = {}

  /** An automatic, non-forced read of one provider's selected account. It waits out Retry-After
   *  and the failure backoff the poller keeps; with `notWithinMs` it also waits while a reading
   *  or an admitted automatic read of that account is that recent, however many callers ask.
   *  Returns whether it started a read. */
  requestUsageReading(
    provider: 'claude' | 'codex',
    options: { notWithinMs?: number } = {}
  ): boolean {
    if (provider === 'claude' && !this.isClaudeOAuthUsageEnabled()) {
      return false
    }
    const current = this.state[provider]
    const limits =
      current === providerDisabledUsageSnapshot(provider)
        ? this.providerUsageGate.peekSuspendedReading(provider)
        : current
    const now = Date.now()
    if (this.isFetching || this.isRetryAfterActive(limits)) {
      return false
    }
    if (limits?.status === 'error' && !this.failureRetryDue(provider, now)) {
      return false
    }
    if (options.notWithinMs !== undefined) {
      const checkedAt = limits?.status === 'ok' ? this.providerCheckedAt(provider, limits) : null
      const admitted = this.automaticReadingAt[provider]
      // After a switch, another account's read says nothing about this one.
      const sameAccount = admitted?.source === this.usageReadingAccounts[provider]
      const last = Math.max(
        (sameAccount && admitted?.at) || Number.NEGATIVE_INFINITY,
        checkedAt ?? Number.NEGATIVE_INFINITY
      )
      if (now - last < options.notWithinMs) {
        return false
      }
    }
    this.automaticReadingAt[provider] = { at: now, source: this.usageReadingAccounts[provider] }
    // Starts the failure clock as the poller's own retries do.
    this.lastActiveFailureRetryAtByProvider[provider] = now
    // Existing native chats recovering from a quota hold still need reads even if their TUI is disabled.
    void (
      provider === 'claude'
        ? this.fetchClaudeOnly({ allowDisabled: true })
        : this.fetchCodexOnly({ allowDisabled: true })
    ).catch(() => {})
    return true
  }

  override evictInactiveCodexCache(accountId: string): void {
    this.pendingChatCodexReads.delete(accountId)
    this.chatCodexReads.delete(accountId)
    super.evictInactiveCodexCache(accountId)
  }
}
