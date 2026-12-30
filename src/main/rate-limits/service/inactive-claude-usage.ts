import { isSameUsageSlot } from '#shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { InactiveClaudeAccount } from '../providers/claude/claude-managed-account-usage'
import type { ClaudeUsageProxySettings } from '../providers/claude/claude-settings-proxy'
import type { ActiveReadings } from './active-readings'
import { allowsClaudeUsagePanelSupplement, type ClaudeUsageAccount } from './claude-usage-account'
import { isRetryAfterActive } from './failure-backoff'
import type { FetchCycles } from './fetch-cycles'
import type { ExternalUsageService } from './external-usage-service'
import { pruneInactiveUsage } from './inactive-account-readings'
import type { ProviderUsageGate } from './provider-usage-gate'
import type { InactiveClaudeCoordinatorState } from './service-inactive-claude-coordination'
import { runInactiveClaudeAccountsCoordinator } from './service-inactive-claude-fetch'
import {
  applyStalePolicy,
  hasKnownProvenanceChange,
  withoutResetWindows
} from './service-result-policy'
import type { UsageReadingHistory } from './usage-reading-history'

/** Usage of the saved Claude accounts other than the one the poll reads. */
export class InactiveClaudeUsage {
  readonly cache = new Map<string, ProviderRateLimits>()
  readonly fetching = new Set<string>()
  private accountsResolver: (() => InactiveClaudeAccount[]) | null = null
  private generation = 0
  private lastFetchAt = 0

  constructor(
    private readonly deps: {
      gate: ProviderUsageGate
      readings: ActiveReadings
      claude: ClaudeUsageAccount
      cycles: FetchCycles
      externalUsage?: ExternalUsageService
      history: UsageReadingHistory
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
    const { claude, gate, cycles, history, push } = this.deps
    const externalIds = await this.fetchExternalAccounts(nativeChatPreview, force, only)
    // Why: a switch read naming only external accounts has nothing left for the native coordinator.
    if (only && only.size > 0 && [...only].every((id) => externalIds.has(id))) {
      return
    }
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
        resolveAccounts: () =>
          (this.accountsResolver?.() ?? []).filter(
            (account) => !this.deps.externalUsage?.isExternal('claude', account.id)
          ),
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
        recordReading: (limits, accountId) => history.record(limits, accountId),
        pushToRenderer: push
      },
      nativeChatPreview,
      force,
      only
    )
  }

  /** Reads every externally sourced account at once; returns their ids so native reads skip them. */
  private async fetchExternalAccounts(
    nativeChatPreview: boolean,
    force: boolean,
    only: ReadonlySet<string> | undefined
  ): Promise<Set<string>> {
    const { gate, history, push, externalUsage, isStopped } = this.deps
    const reads = (this.accountsResolver?.() ?? []).flatMap((account) => {
      const source = externalUsage?.resolveFor('claude', account.id)
      return source?.mode === 'external' ? [{ account, config: source.external }] : []
    })
    const externalIds = new Set(reads.map(({ account }) => account.id))
    const enabled = nativeChatPreview
      ? gate.isEnabledForPreview('claude')
      : gate.isEnabled('claude')
    const wanted = reads.filter(({ account }) => !only || only.has(account.id))
    if (!externalUsage || !enabled || isStopped() || wanted.length === 0) {
      return externalIds
    }
    this.prune()
    const generation = this.generation
    // Force reaches every read: accounts may use different commands, and the runner joins shared ones.
    const settled = await Promise.all(
      wanted.map(async ({ account, config }) => ({
        accountId: account.id,
        reading: await externalUsage.readAccount(
          'claude',
          config,
          account.id,
          claudeAccountRuntime(account),
          { force }
        )
      }))
    )
    if (isStopped() || generation !== this.generation) {
      return externalIds
    }
    for (const { accountId, reading } of settled) {
      this.cache.set(accountId, reading)
      history.record(reading, accountId)
    }
    push()
    return externalIds
  }

  evict(accountId: string): void {
    this.discardRunningReads()
    this.deps.coord.activePass?.abort()
    this.cache.delete(accountId)
    this.fetching.delete(accountId)
    this.deps.push()
  }

  forgetAll(): void {
    this.cache.clear()
    this.fetching.clear()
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
    if (!current || current === before) {
      return applyStalePolicy(fresh, before)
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

function claudeAccountRuntime(account: InactiveClaudeAccount): {
  runtime: 'host' | 'wsl'
  wslDistro: string | null
} {
  const runtime = account.managedAuthRuntime ?? 'host'
  return { runtime, wslDistro: runtime === 'wsl' ? (account.wslDistro ?? null) : null }
}
