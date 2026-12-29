import type { RateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  isWslDistroNotRunningRefusal,
  wslNotRunningRefusalDistro
} from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import type { ActiveReadings } from './active-readings'
import type { AntigravityUsage } from './antigravity-usage'
import type { ClaudeUsageAccount } from './claude-usage-account'
import type { CredentialChangeWatcher } from './credential-change-fingerprint'
import {
  isRetryAfterActive,
  isWithinRefetchLimit,
  shouldSkipAutomatedFetch,
  type FailureBackoff
} from './failure-backoff'
import type { ProviderUsageGate } from './provider-usage-gate'
import { buildImmediateFullFetchOptions, type FullFetchOptions } from './service-claude-freshness'
import { UsagePollScheduler } from './service-poll-scheduler'
import {
  DEFAULT_POLL_MS,
  DEFERRED_STARTUP_ACTIVE_REFRESH_MS,
  normalizePollingInterval,
  type ActiveRateLimitProvider,
  type ActiveWindowRefreshPlan
} from './service-types'
import {
  canBootstrapVisibleRateLimitWindow,
  isWatchedRateLimitWindow
} from './service-window-lifecycle'
import type { CodebuddyLane } from './service-codebuddy-lane'
import type { SharedFetchQueue } from './shared-fetch-queue'
import type { UsageRefreshPlan } from './usage-refresh-plan'
import type { UsageWindow } from './usage-window'

/** Reads due providers on a timer and when usage comes into view, while someone is watching. */
export class UsagePolling {
  private pollInterval: number = DEFAULT_POLL_MS
  private readonly scheduler = new UsagePollScheduler()
  private deferredStartupTimer: ReturnType<typeof setTimeout> | null = null
  /** Refused readings to take again once the lane that reads them is free. */
  private readonly owedRereads = new Set<ActiveRateLimitProvider>()

  constructor(
    private readonly deps: {
      gate: ProviderUsageGate
      readings: ActiveReadings
      backoff: FailureBackoff
      claude: ClaudeUsageAccount
      credentialWatcher: CredentialChangeWatcher
      window: UsageWindow
      queue: SharedFetchQueue
      codebuddy: CodebuddyLane
      antigravity: AntigravityUsage
      plan: UsageRefreshPlan
      isStopped: () => boolean
      getState: () => Promise<RateLimitState>
    }
  ) {}

  setInterval(ms: number): void {
    this.pollInterval = normalizePollingInterval(ms)
    this.scheduler.clear()
    this.scheduler.markRegularPoll(Date.now())
    this.sync()
  }

  start(): void {
    this.scheduler.start()
  }

  stop(): void {
    this.scheduler.stop()
    this.clearDeferredStartup()
  }

  sync(): void {
    this.scheduler.sync({
      isStopped: this.deps.isStopped,
      isWatched: () => this.isWatched(),
      pollInterval: this.pollInterval,
      nextResetAt: (now) => this.deps.plan.nextReset(now).at,
      nextFailureRetryAt: (now) => this.deps.plan.nextFailureRetryAt(now),
      onRegularPoll: () => this.fetchAll({ scheduled: true }),
      onOneOff: (retryDue) => this.runOneOff(retryDue),
      resync: () => this.sync()
    })
  }

  scheduleDeferredStartup(): void {
    this.clearDeferredStartup()
    this.deferredStartupTimer = setTimeout(() => {
      this.deferredStartupTimer = null
      void this.refreshIfWatched({ allowVisibleBootstrap: true })
    }, DEFERRED_STARTUP_ACTIVE_REFRESH_MS)
  }

  clearDeferredStartup(): void {
    clearTimeout(this.deferredStartupTimer ?? undefined)
    this.deferredStartupTimer = null
  }

  isWatched(): boolean {
    return isWatchedRateLimitWindow(this.deps.gate.viewers, this.deps.window.current)
  }

  async fetchAll(options?: FullFetchOptions & { startedAt?: number }): Promise<void> {
    const { queue, antigravity, plan, readings, backoff, claude } = this.deps
    // Only a refresh that names CodeBuddy may retry a rejected login; a broad refresh that
    // happens to carry Claude or Codex display lists must not spend the CodeBuddy login.
    const codebuddyRequest =
      options?.force && options.explicit && options.codebuddyExplicit !== false
        ? 'user'
        : options?.force
          ? 'watch'
          : 'poll'
    void this.deps.codebuddy.fetch(codebuddyRequest).catch(() => {})
    // Antigravity runs on its own lane so slow `agy` CLI probes never serialize other providers.
    // A busy shared lane makes every focus event plan a full fetch; don't spawn agy for each one.
    if (options?.force || !queue.isFetching || !isWithinRefetchLimit(antigravity.lane.startedAt)) {
      void antigravity.lane.fetch({ force: options?.force ?? false }).catch(() => {})
    }
    if (!queue.isFetching || options?.scheduled) {
      plan.admittedResets.clear()
    }
    if (queue.isFetching) {
      if (options?.force || options?.scheduled) {
        return queue.queueFull(options)
      }
      return
    }
    const startedAt = options?.startedAt ?? Date.now()
    this.scheduler.markRegularPoll(startedAt)
    for (const provider of ['claude', 'codex', 'kimi', 'grok', 'antigravity'] as const) {
      if (
        readings.current[provider]?.status === 'error' &&
        (options?.force || !shouldSkipAutomatedFetch(provider, readings.current[provider])) &&
        backoff.lastRetryAt[provider] > 0
      ) {
        backoff.lastRetryAt[provider] = startedAt
      }
    }
    // Only user-forced refreshes bypass Retry-After.
    const opts = buildImmediateFullFetchOptions(options, claude.queueScope(), startedAt)
    return queue.runFull(opts)
  }

  /** Reads whatever is due now, first whichever login changed since its last failure. */
  async refreshDue(): Promise<RateLimitState> {
    await this.refreshChangedCredentials()
    if (!this.deps.isStopped()) {
      await this.runPlan(this.deps.plan.next(Date.now()))
    }
    return this.deps.getState()
  }

  async refreshIfWatched(options?: { allowVisibleBootstrap?: boolean }): Promise<void> {
    const isAllowed = (): boolean =>
      this.isWatched() || (options?.allowVisibleBootstrap === true && this.canBootstrap())
    if (isAllowed()) {
      await this.refreshChangedCredentials(isAllowed)
      if (!this.deps.isStopped() && isAllowed()) {
        await this.runPlan(this.deps.plan.next(Date.now()))
      }
    }
  }

  /** Reads again what `distro` refused while stopped. */
  rereadAfterWslStart(distro: string): void {
    for (const { provider, limits } of this.deps.plan.activeProviders()) {
      if (wslNotRunningRefusalDistro(limits?.error) === distro.toLowerCase()) {
        this.owedRereads.add(provider)
      }
    }
    this.runOwedRereads()
  }

  afterLaneSettled(): void {
    this.runOwedRereads()
    this.sync()
  }

  private runOwedRereads(): void {
    const { plan, queue, antigravity, isStopped } = this.deps
    const providers: ActiveRateLimitProvider[] = []
    for (const { provider, limits } of plan.activeProviders()) {
      const busy = provider === 'antigravity' ? antigravity.lane.isBusy() : queue.isFetching
      if (
        !busy &&
        this.owedRereads.delete(provider) &&
        isWslDistroNotRunningRefusal(limits?.error)
      ) {
        providers.push(provider)
      }
    }
    if (providers.length > 0 && !isStopped()) {
      void this.runPlan({ kind: 'providers', providers }).catch(() => {})
    }
  }

  refreshAntigravityIfDue(now: number): void {
    const { plan, antigravity, readings, backoff } = this.deps
    if (!plan.isDue('antigravity', now) || antigravity.lane.isBusy()) {
      return
    }
    if (readings.current.antigravity?.status === 'error') {
      backoff.lastRetryAt.antigravity = now
    }
    void antigravity.lane.fetch().catch(() => {})
  }

  private canBootstrap(): boolean {
    return canBootstrapVisibleRateLimitWindow(
      this.deps.window.current,
      this.deps.plan.activeProviders()
    )
  }

  private async runPlan(plan: ActiveWindowRefreshPlan): Promise<void> {
    const { queue, antigravity, backoff, readings } = this.deps
    if (plan.kind === 'none') {
      return
    }
    // CodeBuddy's lane never spends the shared queue, so a recent shared failure must not
    // delay its due read; a full plan names no providers and the lane re-checks due-ness.
    void this.deps.codebuddy.fetch().catch(() => {})
    if (isWithinRefetchLimit(queue.threwAt)) {
      return
    }
    if (plan.kind === 'full') {
      const now = Date.now()
      for (const { provider: p, limits } of this.deps.plan.activeProviders()) {
        const ready = p === 'antigravity' ? !antigravity.lane.isBusy() : !queue.isFetching
        if (
          p !== 'codebuddy' &&
          ready &&
          limits?.status === 'error' &&
          !shouldSkipAutomatedFetch(p, limits)
        ) {
          backoff.lastRetryAt[p] = now
        }
      }
      await this.fetchAll({ startedAt: now })
      return
    }
    const sharedProviders = plan.providers.filter(
      (provider) => provider !== 'antigravity' && provider !== 'codebuddy'
    )
    if (plan.providers.includes('antigravity') && !antigravity.lane.isBusy()) {
      backoff.lastRetryAt.antigravity = Date.now()
      void antigravity.lane.fetch().catch(() => {})
    }
    if (sharedProviders.length === 0 || queue.isFetching) {
      if (queue.isFetching && sharedProviders.includes('kimi') && readings.current.kimi === null) {
        void queue.fetchMissingKimi().catch(() => {})
      }
      return
    }
    const now = Date.now()
    sharedProviders.forEach((provider) => {
      backoff.lastRetryAt[provider] = now
    })
    const singleFetchers: Partial<Record<ActiveRateLimitProvider, () => Promise<void>>> = {
      claude: () => queue.fetchClaude(),
      codex: () => queue.fetchCodex(),
      kimi: () => queue.fetchKimi(),
      grok: () => queue.fetchGrok()
    }
    for (const provider of sharedProviders) {
      await singleFetchers[provider]?.()
    }
  }

  private async runOneOff(retryDue: boolean): Promise<void> {
    if (!this.isWatched() || this.deps.isStopped()) {
      return
    }
    const now = Date.now()
    const providers = retryDue ? this.deps.plan.dueFailureRetries(now) : []
    if (providers.length > 0) {
      return this.runPlan({ kind: 'providers', providers })
    }
    const { provider, at } = this.deps.plan.nextReset(now)
    if (provider && at <= now) {
      this.deps.plan.admittedResets.add(provider)
      const plan: ActiveWindowRefreshPlan = { kind: 'providers', providers: [provider] }
      void this.runPlan(plan).catch(() => {})
    }
  }

  private refreshChangedCredentials(isAllowed = (): boolean => true): Promise<void> {
    const { isStopped, credentialWatcher, readings, gate, backoff, queue, plan } = this.deps
    const canContinue = (): boolean => !isStopped() && isAllowed()
    return credentialWatcher.refreshAndDispatch({
      getLimits: (p) => readings.current[p],
      canContinue,
      isEligible: (p) =>
        canContinue() &&
        gate.isActiveForPolling(p) &&
        (p !== 'claude' || this.deps.claude.isOAuthEnabled()) &&
        !isRetryAfterActive(readings.current[p]) &&
        !shouldSkipAutomatedFetch(p, readings.current[p]),
      resetBackoff: (p, now) => {
        backoff.streaks[p] = 0
        backoff.lastRetryAt[p] = now
        this.deps.claude.lastCheckedAt = p === 'claude' ? null : this.deps.claude.lastCheckedAt
      },
      canDeferToFullPlan: (now) =>
        !queue.isFetching && !isWithinRefetchLimit(queue.threwAt) && plan.next(now).kind === 'full',
      fetchProvider: (p) =>
        ({
          claude: () => queue.fetchClaude({ force: true }),
          codex: () => queue.fetchCodex({ force: true }),
          grok: () => queue.fetchGrok({ force: true }),
          kimi: () => queue.fetchKimi({ force: true }),
          // Detached: the lane coalesces and re-checks credential versions itself, and a slow
          // meter must not delay the sibling refreshes dispatched after this one.
          codebuddy: () => {
            void this.deps.codebuddy.fetch('watch').catch(() => {})
            return Promise.resolve()
          }
        })[p]()
    })
  }
}
