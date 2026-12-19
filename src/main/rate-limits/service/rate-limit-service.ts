import type { BrowserWindow } from 'electron'
import {
  USAGE_PROVIDER_KEYS,
  type UsageLastGoodStore
} from '../usage-last-good/usage-last-good-store'
import { RateLimitServiceTargetUsageRead } from './service-target-usage-read'
import {
  bindRateLimitWindowListeners,
  readPersistedCredentialFlags
} from './service-window-lifecycle'
import {
  type CodexAccountSelectionTarget,
  normalizeCodexAccountSelectionTarget
} from '../../../shared/agent-accounts/codex/codex-selection-lane'
import {
  MIN_REFETCH_MS,
  type CodexHomePathResolver,
  type KimiHomeResolver,
  type ClaudeAuthPreparationResolver,
  type OpenCodeGoRateLimitConfig,
  type ClaudeOAuthUsageEnabledResolver,
  type MuseUsageEnabledResolver,
  type ProviderUsagePolicyResolver,
  type GeminiCliOAuthEnabledResolver,
  type InactiveCodexAccountInfo,
  type InternalRateLimitState
} from './service-types'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import {
  localAccountRuntimeTargetKey,
  type LocalAccountRuntimeTarget
} from '../../../shared/agent-accounts/local-account-runtime'
import {
  type ClaudeAccountSelectionTarget,
  normalizeClaudeAccountSelectionTarget
} from '../../claude-accounts/selection/runtime-selection'
import type { InactiveClaudeAccount } from '../providers/claude/claude-managed-account-usage'
import type { RateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { NetworkProxySettings } from '../../../shared/network/network-proxy'
import type { AccountStreamUsage } from './service-publication'
import { withCodexUsageRetry } from '../providers/codex/codex-usage-refresh-retry'

export class RateLimitService extends RateLimitServiceTargetUsageRead {
  /** A person's Codex refresh: a held Codex login it checks may send once more. */
  refreshCodexForUser = (target?: CodexAccountSelectionTarget): Promise<RateLimitState> =>
    withCodexUsageRetry(() => this.refreshCodexForTarget(target, true))

  private lastOwnerReturnAt = Number.NEGATIVE_INFINITY
  private usageLastGood: UsageLastGoodStore | null = null
  private readonly touchedBeforeRestore = new Set<(typeof USAGE_PROVIDER_KEYS)[number]>()

  setUsageLastGoodStore(store: UsageLastGoodStore): Promise<void> {
    this.usageLastGood = store
    return store.loaded.then((restored) => {
      const seeded = { ...this.state }
      for (const k of USAGE_PROVIDER_KEYS) {
        seeded[k] = this.touchedBeforeRestore.has(k)
          ? seeded[k]
          : (seeded[k] ?? restored[k] ?? null)
      }
      this.updateState(seeded)
    })
  }

  protected override updateState(next: InternalRateLimitState): void {
    USAGE_PROVIDER_KEYS.forEach(
      (k) => next[k] !== this.state[k] && this.touchedBeforeRestore.add(k)
    )
    super.updateState(next)
    this.usageLastGood?.record(next)
  }
  protected override recordLiveUsagePersistence(next: InternalRateLimitState): void {
    USAGE_PROVIDER_KEYS.forEach((k) => next[k] !== undefined && this.touchedBeforeRestore.add(k))
    super.recordLiveUsagePersistence(next)
    this.usageLastGood?.record(next)
  }

  refreshOnOwnerReturn(): Promise<void> {
    const now = Date.now()
    const elapsed = now - this.lastOwnerReturnAt
    // Admit and restamp after a backward clock change.
    if (elapsed >= 0 && elapsed < MIN_REFETCH_MS) {
      return Promise.resolve()
    }
    this.lastOwnerReturnAt = now
    return this.refreshIfWatched()
  }

  setCodexHomePathResolver(resolver: CodexHomePathResolver): void {
    this.codexHomePathResolver = resolver
  }

  setCodexFetchTarget(target?: CodexAccountSelectionTarget): void {
    const next = normalizeCodexAccountSelectionTarget(target)
    if (!this.isSameCodexTarget(this.codexFetchTarget, next)) {
      this.credentialChangeWatcher.clear('codex')
    }
    this.codexFetchTarget = next
  }

  setKimiHomeResolver(resolver: KimiHomeResolver): void {
    this.kimiHomeResolver = resolver
    this.credentialChangeWatcher.clear('kimi')
  }

  setClaudeAuthPreparationResolver(resolver: ClaudeAuthPreparationResolver): void {
    this.claudeAuthPreparationResolver = resolver
  }

  setClaudeFetchTarget(target?: ClaudeAccountSelectionTarget): void {
    const next = normalizeClaudeAccountSelectionTarget(target)
    if (!this.isSameClaudeTarget(this.claudeFetchTarget, next)) {
      this.credentialChangeWatcher.clear('claude')
    }
    this.claudeFetchTarget = next
  }

  setOpenCodeGoConfigResolver(
    resolver: () => OpenCodeGoRateLimitConfig,
    apiKeyResolver?: () => string | null | Promise<string | null>
  ): void {
    this.openCodeGoConfigResolver = resolver
    this.openCodeGoApiKeyResolver = apiKeyResolver ?? null
  }

  setGeminiCliOAuthEnabledResolver(resolver: GeminiCliOAuthEnabledResolver): void {
    this.geminiCliOAuthEnabledResolver = resolver
  }

  setClaudeOAuthUsageEnabledResolver(resolver: ClaudeOAuthUsageEnabledResolver): void {
    this.claudeOAuthUsageEnabledResolver = resolver
  }

  // Retain only readings actually received from the terminal feed.
  discardClaudeOAuthUsage(): void {
    this.claudeUsageAbortController.abort()
    this.claudeUsageAbortController = new AbortController()
    this.claudeFetchGeneration += 1
    this.inactiveClaudeAccountsGeneration += 1
    this.inactiveClaudeCache.clear()
    this.inactiveClaudeFetching.clear()
    this.lastInactiveClaudeFetchAt = 0
    this.lastClaudeCheckCompletedAt = null
    this.activeFailureStreakByProvider.claude = 0
    this.providerUsageGate.clearSuspendedReading('claude')
    if (!this.isProviderUsageEnabled('claude')) {
      this.updateState({ ...this.state, claude: providerDisabledUsageSnapshot('claude') })
      return
    }
    this.updateState({ ...this.state, claude: this.claudeUsageWithoutOAuth() })
    if (!this.lastClaudeAuthSnapshot) {
      void this.fetchClaudeOnly({ force: true })
    }
  }

  setMuseUsageEnabledResolver(resolver: MuseUsageEnabledResolver): void {
    this.providerUsageGate.setMuseUsageEnabledResolver(resolver)
  }

  setProviderUsagePolicyResolver(resolver: ProviderUsagePolicyResolver): void {
    this.providerUsageGate.setProviderUsagePolicyResolver(resolver)
    this.reconcileProviderUsage()
  }

  setAntigravityFetchTarget(target: LocalAccountRuntimeTarget): void {
    const changed =
      localAccountRuntimeTargetKey(this.antigravityFetchTarget) !==
      localAccountRuntimeTargetKey(target)
    this.antigravityFetchTarget = target
    if (!changed) {
      return
    }
    this.abortAntigravityUsageFetch()
    this.antigravityFetchGeneration += 1
    this.antigravitySnapshotGeneration += 1
    this.antigravityAccounts = []
    this.activeFailureStreakByProvider.antigravity = 0
    this.providerUsageGate.clearSuspendedReading('antigravity')
    const nextAntigravity = this.isProviderUsageEnabled('antigravity')
      ? null
      : providerDisabledUsageSnapshot('antigravity')
    if (this.state.antigravity !== nextAntigravity) {
      this.updateState({ ...this.state, antigravity: nextAntigravity })
    }
    void this.syncAntigravityAccountsSnapshot().catch(() => {})
  }

  setNetworkProxySettingsResolver(resolver: () => NetworkProxySettings): void {
    this.networkProxySettingsResolver = resolver
  }

  setInactiveClaudeAccountsResolver(resolver: () => InactiveClaudeAccount[]): void {
    this.inactiveClaudeAccountsResolver = resolver
    this.inactiveClaudeAccountsGeneration += 1
  }

  setInactiveCodexAccountsResolver(resolver: () => InactiveCodexAccountInfo[]): void {
    this.inactiveCodexAccountsResolver = resolver
    this.inactiveCodexAccountsGeneration += 1
    this.pruneInactiveCodexState()
  }
  attach(mainWindow: BrowserWindow, publishToWindows?: (state: RateLimitState) => void): void {
    this.detachWindowListeners?.()
    this.mainWindow = mainWindow
    this.publishStateToWindows = publishToWindows ?? null
    const onResume = (allowVisibleBootstrap = false): void => {
      this.flushDesktopUsage()
      this.syncPollTimer()
      void this.refreshIfWatched({ allowVisibleBootstrap })
    }
    const detach = bindRateLimitWindowListeners(mainWindow, {
      onFocus: () => onResume(false),
      onVisible: () => onResume(true),
      onPause: () => this.syncPollTimer(),
      onClosed: () => {
        if (this.detachWindowListeners === detach) {
          this.detachWindowListeners = null
        }
        if (this.mainWindow === mainWindow) {
          this.mainWindow = null
          this.usagePublication.clearDesktop()
          this.syncPollTimer()
        }
      }
    })
    this.detachWindowListeners = detach
    this.syncPollTimer()
    this.scheduleDeferredStartupRefresh()
  }

  /** Counts a paired client's usage stream so polls run without a focused window; returns its release. */
  addUsageViewer(): () => void {
    if (++this.usageViewers === 1) {
      // Queue a follow-up cycle only if connecting this viewer actually re-enabled a provider.
      const { sharedReEnabled } = this.reconcileProviderUsageInternal({ triggerRefresh: false })
      const now = Date.now()
      const unwinding = this.isAntigravityFetching && this.antigravityInFlightAborted
      if (this.isFetching) {
        this.triggerAntigravityLaneRefresh(now)
      } else if (unwinding && this.shouldRefreshAntigravityNow(now)) {
        this.antigravityFetchQueued ??= { force: false }
      }
      if (
        sharedReEnabled &&
        this.isFetching &&
        this.getActiveWindowRefreshPlan(now).kind !== 'none'
      ) {
        this.fullFetchQueued ??= { force: false }
      }
      this.syncPollTimer()
    }
    let released = false
    return () => {
      if (!released) {
        released = true
        if (--this.usageViewers === 0) {
          this.reconcileProviderUsage()
        }
      }
    }
  }

  start(options: { fetchImmediately?: boolean } = {}): void {
    this.publicationStopped = false
    this.pollScheduler.start()
    if (options.fetchImmediately !== false) {
      this.clearDeferredStartupRefresh()
      void this.fetchAll()
    } else {
      if (this.mainWindow || this.usageViewers > 0) {
        this.scheduleDeferredStartupRefresh()
      }
      // Passive terminal usage needs account attribution even without a usage viewer.
      if (this.isProviderUsageEnabled('claude') && !this.isClaudeOAuthUsageEnabled()) {
        void this.fetchClaudeOnly({ force: true })
      }
    }
    this.syncPollTimer()
  }

  stop(): Promise<void> {
    // prettier-ignore
    void ((this.publicationStopped = true), (this.cursorRefresh = undefined), this.usagePublication.clear())
    this.abortActiveFetchCycle()
    this.clearQueuedFetches()
    // prettier-ignore
    void (this.inactiveClaudeFetching.clear(), this.inactiveCodexFetching.clear(), this.resolveAndClearFetchIdleWaiters(), this.stopTimer())
    this.clearDeferredStartupRefresh()
    this.detachWindowListeners?.()
    this.detachWindowListeners = this.mainWindow = null
    this.readingsStore?.stop()
    return Promise.all([this.usageHistory?.flush(), this.usageLastGood?.whenSaved()]).then(
      () => undefined
    )
  }

  async getState(): Promise<RateLimitState> {
    return (await this.getStateForAccountStream()).rateLimits
  }

  async getStateForAccountStream(): Promise<AccountStreamUsage> {
    const persisted = await readPersistedCredentialFlags()
    this.pruneInactiveClaudeState()
    this.pruneInactiveCodexState()
    return {
      usageRevision: this.usagePublication.revision,
      rateLimits: {
        ...this.state,
        antigravity: this.publishedAntigravity(),
        ...persisted,
        opencodeGoApiKeyConfigured: this.openCodeGoApiKeyConfigured,
        grokAuthConfigured: this.grokAuthConfigured,
        cursorAuthConfigured: this.cursorAuthConfigured,
        copilotAuthConfigured: this.copilotAuthConfigured,
        claudeTarget: this.claudeFetchTarget,
        codexTarget: this.codexFetchTarget,
        antigravityTarget: this.antigravityFetchTarget,
        inactiveClaudeAccounts: this.buildInactiveArray(
          this.inactiveClaudeCache,
          this.inactiveClaudeFetching
        ),
        inactiveCodexAccounts: this.buildInactiveArray(
          this.inactiveCodexCache,
          this.inactiveCodexFetching
        ),
        antigravityAccounts: this.antigravityAccounts,
        usageHistory: this.usageHistory?.snapshot(),
        inactiveAntigravityReads: this.publishedInactiveAntigravityReads()
      }
    }
  }
}
