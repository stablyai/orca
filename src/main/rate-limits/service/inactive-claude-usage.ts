import { hasUsageData } from '#shared/agent-usage/display/usage-provider-windows'
import { isSameUsageSlot } from '#shared/agent-usage/rate-limits/account-usage-observations'
import { validResetAt } from '#shared/agent-usage/rate-limits/rate-limit-reset-format'
import type {
  ProviderRateLimits,
  RateLimitWindow,
  UsageReadingAccount
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { usageLoginRefusedAt } from '#shared/agent-usage/rate-limits/usage-sign-out'
import {
  buildUsageReadingSeriesKey,
  LOCAL_USAGE_READINGS_HOST_ID,
  normalizeUsageReadingAccountKey,
  type UsageReadingsSnapshot
} from '#shared/agent-usage/rate-limits/usage-readings-types'
import { isFiniteNumber } from '#shared/validation/finite-number'
import type { InactiveClaudeAccount } from '../providers/claude/claude-managed-account-usage'
import type { ClaudeUsageProxySettings } from '../providers/claude/claude-settings-proxy'
import type { UsageReadingsStore } from '../readings/usage-readings-store'
import type { ActiveReadings } from './active-readings'
import { allowsClaudeUsagePanelSupplement, type ClaudeUsageAccount } from './claude-usage-account'
import { isRetryAfterActive } from './failure-backoff'
import type { FetchCycles } from './fetch-cycles'
import { pruneInactiveUsage } from './inactive-account-readings'
import type { ProviderUsageGate } from './provider-usage-gate'
import type { InactiveClaudeCoordinatorState } from './service-inactive-claude-coordination'
import { runInactiveClaudeAccountsCoordinator } from './service-inactive-claude-fetch'
import {
  applyStalePolicy,
  hasKnownProvenanceChange,
  withoutResetWindows
} from './service-result-policy'
import type { UsageStatePublisher } from './usage-state-publisher'
import type { UsageReadingHistory } from './usage-reading-history'

type HydratedWindowKey = 'session' | 'weekly' | 'fableWeekly' | 'monthly'

function readHydratedWindow(
  snapshot: UsageReadingsSnapshot,
  accountKey: string,
  windowKey: HydratedWindowKey,
  lastAuthenticatedAt: number,
  now: number
): { at: number; window: RateLimitWindow } | null {
  const series =
    snapshot.series[
      buildUsageReadingSeriesKey(LOCAL_USAGE_READINGS_HOST_ID, 'claude', accountKey, windowKey)
    ]
  const last = series?.points.at(-1)
  if (!series || !last || last[2] === null) {
    return null
  }
  const at = last[0] * 1000
  const resetAt = validResetAt(last[2] * 1000)
  if (at < lastAuthenticatedAt || resetAt === null || resetAt <= now) {
    return null
  }
  return {
    at,
    window: {
      usedPercent: last[1],
      windowMinutes: series.windowMinutes,
      resetsAt: resetAt,
      resetDescription: null
    }
  }
}

type HydrationTarget = {
  accountKey: string
  lastAuthenticatedAt: number
  readingAccount: UsageReadingAccount
  authProvenance: string
}

function resolveHydrationTarget(account: InactiveClaudeAccount): HydrationTarget | null {
  const accountKey = normalizeUsageReadingAccountKey(account.id)
  const { lastAuthenticatedAt, signedOutAt } = account
  if (
    accountKey === 'default' ||
    !isFiniteNumber(lastAuthenticatedAt) ||
    (signedOutAt != null && signedOutAt >= lastAuthenticatedAt)
  ) {
    return null
  }
  if (account.managedAuthRuntime === 'wsl') {
    const wslDistro = account.wslDistro?.trim()
    if (!wslDistro) {
      return null
    }
    return {
      accountKey,
      lastAuthenticatedAt,
      readingAccount: { accountId: account.id, runtime: 'wsl', wslDistro },
      authProvenance: `profile:${account.id}:wsl:${wslDistro}`
    }
  }
  return {
    accountKey,
    lastAuthenticatedAt,
    readingAccount: { accountId: account.id, runtime: 'host', wslDistro: null },
    authProvenance: `profile:${account.id}`
  }
}

function hydrateAccountFromSnapshot(
  account: InactiveClaudeAccount,
  snapshot: UsageReadingsSnapshot,
  now: number
): ProviderRateLimits | null {
  const target = resolveHydrationTarget(account)
  if (!target) {
    return null
  }
  const { accountKey, lastAuthenticatedAt, readingAccount, authProvenance } = target
  const read = (k: HydratedWindowKey) =>
    readHydratedWindow(snapshot, accountKey, k, lastAuthenticatedAt, now)
  const [s, w, f, m] = [read('session'), read('weekly'), read('fableWeekly'), read('monthly')]
  if (!s && !w && !f && !m) {
    return null
  }
  const updatedAt = Math.max(s?.at ?? 0, w?.at ?? 0, f?.at ?? 0, m?.at ?? 0)
  return {
    provider: 'claude',
    session: s?.window ?? null,
    weekly: w?.window ?? null,
    ...(f ? { fableWeekly: f.window } : {}),
    ...(m ? { monthly: m.window } : {}),
    updatedAt,
    error: null,
    status: 'ok',
    usageMetadata: { readingAccount, authProvenance, hydrated: true }
  }
}

const MAX_HYDRATION_RETRIES = 1

function canHydrateExisting(existing: ProviderRateLimits | undefined, now: number): boolean {
  if (!existing) {
    return true
  }
  return (
    existing.status === 'error' &&
    !hasUsageData(existing) &&
    usageLoginRefusedAt(existing, now) === undefined
  )
}

/** Usage of the saved Claude accounts other than the one the poll reads. */
export class InactiveClaudeUsage {
  readonly cache = new Map<string, ProviderRateLimits>()
  readonly fetching = new Set<string>()
  private accountsResolver: (() => InactiveClaudeAccount[]) | null = null
  private generation = 0
  private lastFetchAt = 0
  private readonly hydratedStores = new WeakSet<UsageReadingsStore>()

  constructor(
    private readonly deps: {
      gate: ProviderUsageGate
      readings: ActiveReadings
      claude: ClaudeUsageAccount
      cycles: FetchCycles
      history: UsageReadingHistory
      publisher: UsageStatePublisher
      coord: InactiveClaudeCoordinatorState
      isSharedLaneFetching: () => boolean
      isStopped: () => boolean
      push: () => void
      networkProxySettings: () => ClaudeUsageProxySettings | undefined
    }
  ) {}

  setAccountsResolver(resolver: () => InactiveClaudeAccount[]): void {
    this.accountsResolver = resolver
    this.discardRunningReads()
  }

  /** Reads already under way no longer count, and the next open may read again. */
  discardRunningReads(): void {
    this.generation += 1
  }

  async fetch(nativeChatPreview = false, force = false, only?: ReadonlySet<string>): Promise<void> {
    const { claude, gate, cycles, history, publisher, push } = this.deps
    await runInactiveClaudeAccountsCoordinator(
      {
        coord: this.deps.coord,
        isEnabled: (preview) =>
          claude.isOAuthEnabled() &&
          (preview ? gate.isEnabledForPreview('claude') : gate.isEnabled('claude')),
        isStopped: this.deps.isStopped,
        getLastFetchAt: () =>
          this.deps.coord.lastFetchGen === this.generation ? this.lastFetchAt : 0,
        setLastFetchAt: (at) => {
          this.lastFetchAt = at
          this.deps.coord.lastFetchGen = this.generation
        },
        resolveAccounts: () => this.accountsResolver?.() ?? [],
        isRetryAfterActive,
        getGeneration: () => this.generation,
        beginCycle: () => {
          const controller = cycles.begin()
          return { controller, signal: claude.fetchSignal(controller.signal) }
        },
        finishCycle: (controller) => cycles.finish(controller),
        readsByHome: () => this.readsByHome(),
        allowUsagePanelSupplement: allowsClaudeUsagePanelSupplement,
        networkProxySettings: this.deps.networkProxySettings,
        cache: this.cache,
        fetching: this.fetching,
        mergeFetch: (fresh, before, current, startedAt) =>
          this.mergeFetch(fresh, before, current, startedAt),
        recordReading: (limits, accountId) => {
          history.record(limits, accountId)
          // A cache-only reading still reaches usage listeners, so idle panes can move off it.
          publisher.publishAccountUsage({
            provider: 'claude',
            accountId,
            rateLimits: limits,
            isFetching: false
          })
        },
        pushToRenderer: push
      },
      nativeChatPreview,
      force,
      only
    )
  }

  evict(accountId: string): void {
    this.discardRunningReads()
    this.deps.coord.activePass?.abort()
    this.cache.delete(accountId)
    this.fetching.delete(accountId)
    this.deps.push()
  }

  forgetAll(): void {
    this.discardRunningReads()
    this.cache.clear()
    this.fetching.clear()
  }

  async hydrateFromReadings(attempt = 0): Promise<void> {
    const { history, claude, isStopped, push } = this.deps
    const readingsStore = history.store
    if (
      !readingsStore ||
      !this.accountsResolver ||
      this.hydratedStores.has(readingsStore) ||
      isStopped() ||
      !claude.isOAuthEnabled()
    ) {
      return
    }
    const checkNow = Date.now()
    const hasEligible = this.accountsResolver().some(
      (account) =>
        canHydrateExisting(this.cache.get(account.id), checkNow) &&
        resolveHydrationTarget(account) !== null
    )
    if (!hasEligible) {
      return
    }
    const startGen = this.generation
    this.hydratedStores.add(readingsStore)
    let snapshot: UsageReadingsSnapshot
    try {
      snapshot = await readingsStore.getSnapshot(LOCAL_USAGE_READINGS_HOST_ID)
    } catch (error) {
      this.hydratedStores.delete(readingsStore)
      throw error
    }
    if (isStopped() || !claude.isOAuthEnabled()) {
      this.hydratedStores.delete(readingsStore)
      return
    }
    if (this.generation !== startGen) {
      this.hydratedStores.delete(readingsStore)
      if (attempt < MAX_HYDRATION_RETRIES) {
        return this.hydrateFromReadings(attempt + 1)
      }
      return
    }
    const now = Date.now()
    let hydratedAny = false
    for (const account of this.accountsResolver?.() ?? []) {
      const existing = this.cache.get(account.id)
      if (!canHydrateExisting(existing, now)) {
        continue
      }
      const hydrated = hydrateAccountFromSnapshot(account, snapshot, now)
      if (!hydrated) {
        continue
      }
      const next = existing ? applyStalePolicy(existing, hydrated) : hydrated
      if (!existing || hasUsageData(next)) {
        this.cache.set(account.id, next)
        hydratedAny = true
      }
    }
    if (hydratedAny) {
      push()
    }
  }

  dropQueued(): void {
    this.deps.coord.queuedForce?.deferred.resolve()
    this.deps.coord.queuedForce = null
  }

  prune(): void {
    pruneInactiveUsage(this.accountsResolver?.(), this.cache, this.fetching)
  }

  /** Unselected accounts on the selected login's home (System default, legacy accounts) reuse its reading. */
  private readsByHome(): Map<string, Promise<ProviderRateLimits>> {
    const { readings, claude, isSharedLaneFetching } = this.deps
    const active = readings.current.claude
    const home = claude.readingSource?.home
    // Why ok + idle only: a running refresh holds old state, and errors must fall through to admission.
    return new Map(
      !isSharedLaneFetching() && home && active?.status === 'ok'
        ? [[home, Promise.resolve(active)]]
        : []
    )
  }

  private mergeFetch(
    fresh: ProviderRateLimits,
    before: ProviderRateLimits | null,
    current: ProviderRateLimits | null,
    startedAt: number
  ): ProviderRateLimits {
    if (!current || current === before || current.usageMetadata?.hydrated) {
      return applyStalePolicy(fresh, current ?? before)
    }
    const liveAccount = current.usageMetadata?.readingAccount
    const fetchedAccount = fresh.usageMetadata?.readingAccount
    if (
      fresh.status !== 'ok' ||
      current.status !== 'ok' ||
      current.usageMetadata?.source !== 'live-session' ||
      hasKnownProvenanceChange(current, fresh) ||
      (liveAccount && fetchedAccount && !isSameUsageSlot(liveAccount, fetchedAccount))
    ) {
      return current
    }
    // Completion does not timestamp the provider's sample. A reused reading can be older still.
    const fetchedObservedAt = Math.min(startedAt, fresh.updatedAt)
    if (current.updatedAt < fetchedObservedAt) {
      return applyStalePolicy(fresh, before)
    }
    const live = withoutResetWindows(current, Date.now())
    // Native receipts only observe session/weekly. The shared merge distinguishes those changes
    // from inherited windows and retains fetched-only fields such as Fable and the plan.
    return this.deps.claude.mergeAlongsideLive(
      {
        ...fresh,
        fableWeekly: fresh.fableWeekly === undefined ? live.fableWeekly : fresh.fableWeekly,
        planType: fresh.planType === undefined ? live.planType : fresh.planType,
        usageMetadata: {
          authProvenance: live.usageMetadata?.authProvenance,
          ...fresh.usageMetadata
        }
      },
      before,
      live
    )
  }
}
