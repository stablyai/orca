import { indexAccountUsageObservations } from '#shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  agyDirectLoginRevision,
  matchesCurrentAgyDirectLoginRevision
} from '../../antigravity/login/agy-direct-login-revision'
import type { ActiveReadings } from './active-readings'
import type { AntigravityUsage } from './antigravity-usage'
import type { ClaudeUsageAccount } from './claude-usage-account'
import type { CodexUsageAccount } from './codex-usage-account'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import {
  isRetryAfterActive,
  shouldSkipAutomatedFetch,
  type FailureBackoff
} from './failure-backoff'
import type { InactiveClaudeUsage } from './inactive-claude-usage'
import type { InactiveCodexUsage } from './inactive-codex-usage'
import type { ProviderUsageGate } from './provider-usage-gate'
import { canRequestUsageReading, type AutomaticReadingMark } from './service-claude-freshness'
import type { SharedFetchQueue } from './shared-fetch-queue'
import { nextReadingSource, type UsageReadingSource } from './usage-reading-source'
import type { UsageRefreshPlan } from './usage-refresh-plan'

type AccountUsageProvider = 'claude' | 'codex' | 'antigravity'

/** What account switching and limit recovery ask about Claude, Codex, and Antigravity usage. */
export class AccountUsageRequests {
  /** When an automatic read of each provider was last admitted, and which account's reading
   *  source the service held then; it counts only for that account. */
  private readonly automaticReadingAt: Partial<Record<AccountUsageProvider, AutomaticReadingMark>> =
    {}
  private antigravityAdmittedScope: { generation: number; directLoginRev: number } | undefined
  private antigravityReadingSource: UsageReadingSource | undefined

  constructor(
    private readonly deps: {
      gate: ProviderUsageGate
      readings: ActiveReadings
      backoff: FailureBackoff
      claude: ClaudeUsageAccount
      codex: CodexUsageAccount
      antigravity: AntigravityUsage
      inactiveClaude: InactiveClaudeUsage
      inactiveCodex: InactiveCodexUsage
      queue: SharedFetchQueue
      plan: UsageRefreshPlan
    }
  ) {}

  /** One provider's applied reading, without the snapshot work `getState` does. */
  reading(provider: AccountUsageProvider): ProviderRateLimits | null {
    if (provider === 'antigravity' && this.deps.antigravity.accounts.target.runtime !== 'host') {
      return null
    }
    const current = this.deps.readings.current[provider]
    const resolved =
      current === providerDisabledUsageSnapshot(provider)
        ? this.deps.gate.peekSuspendedReading(provider)
        : current
    if (
      provider === 'antigravity' &&
      resolved &&
      (resolved.usageMetadata?.readingAccount?.runtime === 'wsl' ||
        (!resolved.usageMetadata?.account?.id &&
          !matchesCurrentAgyDirectLoginRevision(resolved.usageMetadata?.authProvenance)))
    ) {
      return null
    }
    return resolved
  }

  /** The home and auth provenance the selected host-runtime reading was taken under. */
  readingSource(provider: AccountUsageProvider): UsageReadingSource | null {
    if (provider === 'antigravity') {
      const { target, generation } = this.deps.antigravity.accounts
      const limits = this.reading('antigravity')
      if (!limits || limits.status === 'fetching' || limits.status === 'idle') {
        this.antigravityReadingSource = undefined
        return null
      }
      const provenance = `g:${generation}:${limits.usageMetadata?.authProvenance ?? 'host'}`
      this.antigravityReadingSource = nextReadingSource(
        this.antigravityReadingSource,
        target,
        'antigravity:host',
        provenance
      )
      return this.antigravityReadingSource ?? null
    }
    return this.deps[provider].readingSource ?? null
  }

  /** Account recovery uses only attributed data already in memory. */
  cached(provider: 'claude' | 'codex', forSwitch = false) {
    const { gate, inactiveClaude, inactiveCodex } = this.deps
    if (!forSwitch && !gate.isEnabled(provider)) {
      return indexAccountUsageObservations<ProviderRateLimits>(null, [])
    }
    const inactive = provider === 'claude' ? inactiveClaude.cache : inactiveCodex.cache
    return indexAccountUsageObservations(
      this.reading(provider),
      [...inactive].map(([accountId, rateLimits]) => ({ accountId, rateLimits }))
    )
  }

  /** An automatic, non-forced read of one provider's selected account. It waits out Retry-After
   *  and the failure backoff the poller keeps; with `notWithinMs` it also waits while a reading
   *  or an admitted automatic read of that account is that recent, however many callers ask.
   *  Returns whether it started a read. */
  request(provider: AccountUsageProvider, options: { notWithinMs?: number } = {}): boolean {
    const { claude, antigravity, queue, plan, backoff } = this.deps
    if (provider === 'claude' && !claude.isOAuthEnabled()) {
      return false
    }
    if (provider === 'antigravity' && antigravity.accounts.target.runtime !== 'host') {
      return false
    }
    const limits = this.reading(provider)
    const now = Date.now()
    if (provider === 'antigravity') {
      if (
        antigravity.lane.isFetching ||
        isRetryAfterActive(limits) ||
        shouldSkipAutomatedFetch('antigravity', limits)
      ) {
        return false
      }
    } else if (queue.isFetching || isRetryAfterActive(limits)) {
      return false
    }
    const checked = limits ? plan.checkedAt(provider, limits) : null
    const src = this.readingSource(provider) ?? undefined
    const [due, rawAdm] = [backoff.retryDue(provider, now), this.automaticReadingAt[provider]]
    let adm = rawAdm
    const antigravityScope =
      provider === 'antigravity'
        ? { generation: antigravity.accounts.generation, directLoginRev: agyDirectLoginRevision() }
        : undefined
    if (antigravityScope && adm) {
      const sameScope =
        this.antigravityAdmittedScope?.generation === antigravityScope.generation &&
        this.antigravityAdmittedScope?.directLoginRev === antigravityScope.directLoginRev
      if (!sameScope) {
        adm = undefined
      } else if (adm.source === undefined && src !== undefined) {
        adm = { at: adm.at, source: src }
        this.automaticReadingAt.antigravity = adm
      }
    }
    if (
      !canRequestUsageReading(provider, limits, now, checked, due, adm, src, options.notWithinMs)
    ) {
      return false
    }
    this.automaticReadingAt[provider] = { at: now, source: src }
    if (antigravityScope) {
      this.antigravityAdmittedScope = antigravityScope
    }
    // Starts the failure clock as the poller's own retries do.
    backoff.lastRetryAt[provider] = now
    // Existing native chats recovering from a quota hold still need reads even if their TUI is disabled.
    void (
      provider === 'antigravity'
        ? antigravity.lane.fetch({ allowDisabled: true })
        : provider === 'claude'
          ? queue.fetchClaude({ allowDisabled: true })
          : queue.fetchCodex({ allowDisabled: true })
    ).catch(() => {})
    return true
  }
}
