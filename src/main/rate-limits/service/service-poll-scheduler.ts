import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isNonRetryableScheduledFailure } from './service-claude-freshness'
import {
  ACTIVE_FAILURE_REFETCH_MS,
  INDIVIDUALLY_REFRESHABLE_PROVIDERS,
  MAX_ACTIVE_FAILURE_REFETCH_MS,
  MIN_REFETCH_MS,
  resolveProviderRefreshScope,
  type ActiveProviderState,
  type ActiveRateLimitProvider,
  type ActiveWindowRefreshPlan,
  type InternalRateLimitState
} from './service-types'

type AutomatedFetchSkipCheck = (
  provider: ActiveRateLimitProvider,
  limits: ProviderRateLimits | null
) => boolean

export function collectActiveProviderStates(
  state: InternalRateLimitState,
  isProviderActive: (provider: ActiveRateLimitProvider) => boolean,
  claudeOAuthEnabled: boolean
): ActiveProviderState[] {
  const byProvider: Record<ActiveRateLimitProvider, ProviderRateLimits | null> = {
    claude: state.claude,
    codex: state.codex,
    gemini: state.gemini,
    'opencode-go': state.opencodeGo,
    kimi: state.kimi,
    minimax: state.minimax,
    grok: state.grok,
    antigravity: state.antigravity,
    cursor: state.cursor,
    copilot: state.copilot,
    zcode: state.zcode,
    muse: state.muse,
    deepseek: state.deepseek,
    codebuddy: state.codebuddy,
    'mistral-vibe': state.mistralVibe
  }
  return Object.entries(byProvider)
    .filter(([provider]) => isProviderActive(provider as ActiveRateLimitProvider))
    .filter(([provider]) => provider !== 'claude' || claudeOAuthEnabled)
    .map(([provider, limits]) => ({ provider: provider as ActiveRateLimitProvider, limits }))
}

export function planActiveWindowRefresh(args: {
  now: number
  activeProviders: readonly ActiveProviderState[]
  codexGateIsRecent: (limits: ProviderRateLimits | null) => boolean
  isAntigravityLaneBusy: boolean
  shouldSkipAutomatedFetch: AutomatedFetchSkipCheck
  providerCheckedAt: (
    provider: ActiveRateLimitProvider,
    limits: ProviderRateLimits
  ) => number | null
  isRetryAfterActive: (limits: ProviderRateLimits | null) => boolean
  failureRetryDue: (provider: ActiveRateLimitProvider) => boolean
}): ActiveWindowRefreshPlan {
  const retryableFailures: ActiveRateLimitProvider[] = []
  for (const { provider, limits } of args.activeProviders) {
    if (provider === 'codex' && limits?.status !== 'error' && args.codexGateIsRecent(limits)) {
      continue
    }
    if (provider === 'antigravity' && args.isAntigravityLaneBusy) {
      continue
    }
    const isDelegatedCliError =
      (provider === 'kimi' || provider === 'codebuddy') &&
      limits?.status === 'error' &&
      limits.usageMetadata?.failureKind === 'delegated-refresh-required'
    const scope = isDelegatedCliError
      ? 'none'
      : resolveProviderRefreshScope({
          provider,
          limits,
          now: args.now,
          checkedAt: limits ? args.providerCheckedAt(provider, limits) : null,
          skipAutomated: limits ? args.shouldSkipAutomatedFetch(provider, limits) : false,
          retryAfterActive: limits ? args.isRetryAfterActive(limits) : false,
          failureRetryDue: args.failureRetryDue(provider)
        })
    if (scope === 'full') {
      return { kind: 'full' }
    }
    if (scope === 'provider') {
      retryableFailures.push(provider)
    }
  }
  return retryableFailures.length === 0
    ? { kind: 'none' }
    : { kind: 'providers', providers: retryableFailures }
}

export function failureRetryThrottleMs(provider: ActiveRateLimitProvider, streak: number): number {
  return INDIVIDUALLY_REFRESHABLE_PROVIDERS.has(provider)
    ? Math.min(
        ACTIVE_FAILURE_REFETCH_MS * 2 ** Math.max(0, streak - 1),
        MAX_ACTIVE_FAILURE_REFETCH_MS
      )
    : MIN_REFETCH_MS
}

function isEligibleScheduledFailureRetry(
  provider: ActiveRateLimitProvider,
  limits: ProviderRateLimits | null,
  isRetryAfterActive: (limits: ProviderRateLimits | null) => boolean,
  shouldSkipAutomatedFetch: AutomatedFetchSkipCheck
): limits is ProviderRateLimits {
  if (!INDIVIDUALLY_REFRESHABLE_PROVIDERS.has(provider) || limits?.status !== 'error') {
    return false
  }
  if (isRetryAfterActive(limits) || shouldSkipAutomatedFetch(provider, limits)) {
    return false
  }
  return !isNonRetryableScheduledFailure(provider, limits)
}

export function dueScheduledFailureRetryProviders(args: {
  activeProviders: readonly ActiveProviderState[]
  isRetryAfterActive: (limits: ProviderRateLimits | null) => boolean
  shouldSkipAutomatedFetch: AutomatedFetchSkipCheck
  failureRetryDue: (provider: ActiveRateLimitProvider) => boolean
}): ActiveRateLimitProvider[] {
  return args.activeProviders
    .filter(
      ({ provider, limits }) =>
        isEligibleScheduledFailureRetry(
          provider,
          limits,
          args.isRetryAfterActive,
          args.shouldSkipAutomatedFetch
        ) && args.failureRetryDue(provider)
    )
    .map(({ provider }) => provider)
}

function failureRetryDeadline(args: {
  provider: ActiveRateLimitProvider
  limits: ProviderRateLimits
  now: number
  streaks: Record<ActiveRateLimitProvider, number>
  lastRetryAt: Record<ActiveRateLimitProvider, number>
}): number {
  const throttleMs = failureRetryThrottleMs(args.provider, args.streaks[args.provider])
  const baseAt = args.lastRetryAt[args.provider] || args.limits.updatedAt
  let retryAt = baseAt + throttleMs
  if (retryAt <= args.now) {
    retryAt = args.now + Math.min(throttleMs, ACTIVE_FAILURE_REFETCH_MS)
  }
  return retryAt
}

export function computeNextFailureRetryAt(args: {
  now: number
  fetchThrewAt: number
  isWithinRefetchLimit: (since: number) => boolean
  activeProviders: readonly ActiveProviderState[]
  isRetryAfterActive: (limits: ProviderRateLimits | null) => boolean
  shouldSkipAutomatedFetch: (
    provider: ActiveRateLimitProvider,
    limits: ProviderRateLimits | null
  ) => boolean
  isAntigravityLaneBusy: boolean
  isCodebuddyLaneBusy: boolean
  isFetching: boolean
  streaks: Record<ActiveRateLimitProvider, number>
  lastRetryAt: Record<ActiveRateLimitProvider, number>
}): number | null {
  // CodeBuddy's lane never spends the shared queue, so its retry deadline ignores both the
  // shared cooldown below and the shared queue's busy state, mirroring the antigravity lane.
  const codebuddyState = args.activeProviders.find(({ provider }) => provider === 'codebuddy')
  const codebuddyDeadline =
    codebuddyState !== undefined &&
    !args.isCodebuddyLaneBusy &&
    isEligibleScheduledFailureRetry(
      'codebuddy',
      codebuddyState.limits,
      args.isRetryAfterActive,
      args.shouldSkipAutomatedFetch
    )
      ? failureRetryDeadline({
          provider: 'codebuddy',
          limits: codebuddyState.limits,
          now: args.now,
          streaks: args.streaks,
          lastRetryAt: args.lastRetryAt
        })
      : null
  if (args.isWithinRefetchLimit(args.fetchThrewAt)) {
    return codebuddyDeadline !== null
      ? Math.min(codebuddyDeadline, args.fetchThrewAt + MIN_REFETCH_MS)
      : args.fetchThrewAt + MIN_REFETCH_MS
  }
  let earliest: number | null = codebuddyDeadline
  for (const { provider, limits } of args.activeProviders) {
    if (provider === 'codebuddy') {
      continue
    }
    if (
      !isEligibleScheduledFailureRetry(
        provider,
        limits,
        args.isRetryAfterActive,
        args.shouldSkipAutomatedFetch
      )
    ) {
      continue
    }
    if (provider === 'antigravity' ? args.isAntigravityLaneBusy : args.isFetching) {
      continue
    }
    const retryAt = failureRetryDeadline({
      provider,
      limits,
      now: args.now,
      streaks: args.streaks,
      lastRetryAt: args.lastRetryAt
    })
    if (earliest === null || retryAt < earliest) {
      earliest = retryAt
    }
  }
  return earliest
}

/** Arms a single demand-driven timeout only while usage is watched, disarming completely when idle. */
export class UsagePollScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null
  private timerTargetAt: number | null = null
  private started = false
  private tickInFlight = false
  private wasWatched = false
  private lastRegularPollAt = 0

  start(): void {
    this.started = true
  }

  stop(): void {
    this.started = false
    this.tickInFlight = false
    this.wasWatched = false
    this.clear()
  }

  markRegularPoll(now: number): void {
    this.lastRegularPollAt = now
  }

  clear(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
      this.timerTargetAt = null
    }
  }

  sync(args: {
    isStopped: () => boolean
    isWatched: () => boolean
    pollInterval: number
    nextResetAt: (now: number) => number
    nextFailureRetryAt: (now: number) => number | null
    onRegularPoll: () => Promise<void>
    onOneOff: (retryDue: boolean) => Promise<void>
    resync: () => void
  }): void {
    if (!this.started || args.isStopped() || !args.isWatched()) {
      this.wasWatched = false
      this.clear()
      return
    }
    if (this.tickInFlight) {
      return
    }
    const now = Date.now()
    const rearmedFromUnwatched = !this.wasWatched
    this.wasWatched = true
    if (
      rearmedFromUnwatched &&
      (this.lastRegularPollAt === 0 ||
        now < this.lastRegularPollAt ||
        now - this.lastRegularPollAt >= args.pollInterval)
    ) {
      this.lastRegularPollAt = now
    }
    const regularDueAt = this.lastRegularPollAt + args.pollInterval
    const failureRetryAt = args.nextFailureRetryAt(now)
    const targetAt = Math.min(regularDueAt, failureRetryAt ?? Infinity, args.nextResetAt(now))
    if (this.timer && this.timerTargetAt === targetAt) {
      return
    }
    this.clear()
    this.timerTargetAt = targetAt
    this.timer = setTimeout(
      () => {
        this.timer = null
        this.timerTargetAt = null
        if (!this.started || args.isStopped() || !args.isWatched()) {
          return
        }
        const fireNow = Date.now()
        this.tickInFlight = true
        const run =
          fireNow >= this.lastRegularPollAt + args.pollInterval
            ? ((this.lastRegularPollAt = fireNow), args.onRegularPoll())
            : args.onOneOff(failureRetryAt !== null && fireNow >= failureRetryAt)
        void run
          .catch(() => {})
          .finally(() => {
            this.tickInFlight = false
            args.resync()
          })
      },
      Math.max(0, targetAt - now)
    )
  }
}

export function shouldRefreshAntigravityReading(args: {
  active: boolean
  limits: ProviderRateLimits | null
  now: number
  shouldSkipAutomatedFetch: boolean
  checkedAt: number | null
  isRetryAfterActive: boolean
  failureRetryDue: boolean
}): boolean {
  if (!args.active) {
    return false
  }
  const { limits } = args
  if (!limits || limits.status === 'idle' || limits.status === 'fetching') {
    return true
  }
  if (limits.status === 'ok' || limits.status === 'unavailable') {
    if (args.shouldSkipAutomatedFetch) {
      return false
    }
    return (
      args.checkedAt === null ||
      args.now < args.checkedAt ||
      args.now - args.checkedAt >= MIN_REFETCH_MS
    )
  }
  const delegated =
    limits.provider === 'kimi' && limits.usageMetadata?.failureKind === 'delegated-refresh-required'
  return limits.status === 'error' && !args.isRetryAfterActive && !delegated && args.failureRetryDue
}
