import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { isBackgroundRefreshSuspended } from '../../power/system-power-lifecycle'
import type { ActiveReadings } from './active-readings'
import type { AntigravityUsage } from './antigravity-usage'
import type { ClaudeUsageAccount } from './claude-usage-account'
import type { CodexUsageAccount } from './codex-usage-account'
import {
  isRetryAfterActive,
  isWithinRefetchLimit,
  shouldSkipAutomatedFetch,
  type FailureBackoff
} from './failure-backoff'
import type { ProviderUsageGate } from './provider-usage-gate'
import {
  collectActiveProviderStates,
  computeNextFailureRetryAt,
  dueScheduledFailureRetryProviders,
  planActiveWindowRefresh,
  shouldRefreshAntigravityReading
} from './service-poll-scheduler'
import { nextReset } from './service-reset-poll'
import type {
  ActiveProviderState,
  ActiveRateLimitProvider,
  ActiveWindowRefreshPlan
} from './service-types'

/** Says which providers are due for an automatic read, and when the next one will be. */
export class UsageRefreshPlan {
  /** Providers already read for a limit that reset since the last regular poll. */
  readonly admittedResets = new Set<ActiveRateLimitProvider>()

  constructor(
    private readonly deps: {
      gate: ProviderUsageGate
      readings: ActiveReadings
      backoff: FailureBackoff
      claude: ClaudeUsageAccount
      codex: CodexUsageAccount
      antigravity: AntigravityUsage
      codebuddy: { readonly isBusy: () => boolean }
      queue: { readonly isFetching: boolean; readonly threwAt: number }
    }
  ) {}

  activeProviders(state = this.deps.readings.current): ActiveProviderState[] {
    return collectActiveProviderStates(
      state,
      (provider) => this.deps.gate.isActiveForPolling(provider),
      this.deps.claude.isOAuthEnabled()
    )
  }

  next(now: number): ActiveWindowRefreshPlan {
    const { codex, antigravity, backoff } = this.deps
    return planActiveWindowRefresh({
      now,
      activeProviders: this.activeProviders(),
      codexGateIsRecent: (limits) => codex.gateAt(limits, now) !== undefined,
      isAntigravityLaneBusy: antigravity.lane.isBusy(),
      shouldSkipAutomatedFetch,
      providerCheckedAt: (provider, limits) => this.checkedAt(provider, limits),
      isRetryAfterActive,
      failureRetryDue: (provider) => backoff.retryDue(provider, now)
    })
  }

  nextFailureRetryAt(now: number): number | null {
    const { backoff, queue, antigravity, codebuddy } = this.deps
    return computeNextFailureRetryAt({
      now,
      fetchThrewAt: queue.threwAt,
      isWithinRefetchLimit,
      activeProviders: this.activeProviders(),
      isRetryAfterActive,
      shouldSkipAutomatedFetch,
      isAntigravityLaneBusy: antigravity.lane.isBusy(),
      isCodebuddyLaneBusy: codebuddy.isBusy(),
      isFetching: queue.isFetching,
      streaks: backoff.streaks,
      lastRetryAt: backoff.lastRetryAt
    })
  }

  dueFailureRetries(now: number): ActiveRateLimitProvider[] {
    return dueScheduledFailureRetryProviders({
      activeProviders: this.activeProviders(),
      isRetryAfterActive,
      shouldSkipAutomatedFetch,
      failureRetryDue: (p) => this.deps.backoff.retryDue(p, now)
    })
  }

  nextReset(now: number) {
    const { readings, queue, backoff, claude, codex } = this.deps
    const state = {
      ...readings.current,
      antigravity: this.deps.antigravity.billing.published()
    }
    return nextReset({
      active: isBackgroundRefreshSuspended() ? [] : this.activeProviders(state),
      busy: queue.isFetching,
      antigravityBusy: this.deps.antigravity.lane.isFetching,
      admitted: this.admittedResets,
      last: backoff.lastRetryAt,
      claudeCheckedAt: claude.lastCheckedAt,
      codexGateAt: codex.gateAt(readings.current.codex, now) ?? 0,
      fetchThrewAt: queue.threwAt
    })
  }

  isDue(provider: 'antigravity' | 'kimi', now: number): boolean {
    const { readings, gate, backoff } = this.deps
    const limits = readings.current[provider]
    return shouldRefreshAntigravityReading({
      active: gate.isActiveForPolling(provider),
      limits,
      now,
      shouldSkipAutomatedFetch: shouldSkipAutomatedFetch(provider, limits),
      checkedAt: limits ? this.checkedAt(provider, limits) : null,
      isRetryAfterActive: isRetryAfterActive(limits),
      failureRetryDue: backoff.retryDue(provider, now)
    })
  }

  /** When a provider's reading was last checked; Claude counts its last completed check. */
  checkedAt(provider: ActiveRateLimitProvider, limits: ProviderRateLimits): number | null {
    return provider === 'claude' ? this.deps.claude.lastCheckedAt : limits.updatedAt
  }
}
