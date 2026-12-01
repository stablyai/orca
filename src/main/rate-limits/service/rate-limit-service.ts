import type { BrowserWindow } from 'electron'
import { hasMiniMaxSessionCookie } from '../../minimax/minimax-cookie-store'
import { hasMiniMaxApiKey } from '../../minimax/minimax-api-key-store'
import { hasZcodePlanApiKey } from '../../zcode/zcode-plan-api-key-store'
import { RateLimitServiceTargetUsageRead } from './service-target-usage-read'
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
  type MiniMaxRateLimitConfig,
  type AntigravityUsageEnabledResolver,
  type ClaudeOAuthUsageEnabledResolver,
  type MuseUsageEnabledResolver,
  type GatedUsageProvider,
  type InternalRateLimitState,
  type ProviderUsagePolicyResolver,
  type ZcodePlanRateLimitConfig,
  type InactiveCodexAccountInfo
} from './service-types'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import type { LocalAccountRuntimeTarget } from '../../../shared/agent-accounts/local-account-runtime'
import {
  type ClaudeAccountSelectionTarget,
  normalizeClaudeAccountSelectionTarget
} from '../../claude-accounts/selection/runtime-selection'
import type { InactiveClaudeAccount } from '../providers/claude/claude-managed-account-usage'
import type { RateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { NetworkProxySettings } from '../../../shared/network/network-proxy'

export class RateLimitService extends RateLimitServiceTargetUsageRead {
  private lastOwnerReturnAt = Number.NEGATIVE_INFINITY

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
    this.codexFetchTarget = normalizeCodexAccountSelectionTarget(target)
  }

  setKimiHomeResolver(resolver: KimiHomeResolver): void {
    this.kimiHomeResolver = resolver
  }

  setClaudeAuthPreparationResolver(resolver: ClaudeAuthPreparationResolver): void {
    this.claudeAuthPreparationResolver = resolver
  }

  setClaudeFetchTarget(target?: ClaudeAccountSelectionTarget): void {
    this.claudeFetchTarget = normalizeClaudeAccountSelectionTarget(target)
  }

  setOpenCodeGoConfigResolver(
    resolver: () => OpenCodeGoRateLimitConfig,
    apiKeyResolver?: () => string | null | Promise<string | null>
  ): void {
    this.openCodeGoConfigResolver = resolver
    this.openCodeGoApiKeyResolver = apiKeyResolver ?? null
  }

  setMiniMaxConfigResolver(
    resolver: () => MiniMaxRateLimitConfig | Promise<MiniMaxRateLimitConfig>
  ): void {
    this.miniMaxConfigResolver = resolver
  }

  setZcodePlanConfigResolver(
    resolver: () => ZcodePlanRateLimitConfig | Promise<ZcodePlanRateLimitConfig>
  ): void {
    this.zcodePlanConfigResolver = resolver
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

  reconcileProviderUsage(options: { triggerRefresh?: boolean } = {}): boolean {
    const slots: readonly (readonly [GatedUsageProvider, keyof InternalRateLimitState])[] = [
      ['claude', 'claude'],
      ['codex', 'codex'],
      ['opencode-go', 'opencodeGo'],
      ['minimax', 'minimax'],
      ['grok', 'grok'],
      ['cursor', 'cursor'],
      ['zcode', 'zcode'],
      ['muse', 'muse']
    ]
    const nextState: InternalRateLimitState = { ...this.state }
    let stateChanged = false
    let reEnabled = false

    for (const [provider, slot] of slots) {
      const policy = this.getProviderUsagePolicy(provider)
      const previousPolicy = this.providerUsageGate.recordPolicyTransition(provider, policy)
      const disabledSnapshot = providerDisabledUsageSnapshot(provider)
      if (policy === 'disabled') {
        if (this.state[slot] !== disabledSnapshot) {
          this.providerUsageGate.suspendReading(provider, this.state[slot])
          this.abortProviderUsage(provider)
          this.activeFailureStreakByProvider[provider] = 0
          nextState[slot] = disabledSnapshot
          stateChanged = true
        }
        continue
      }
      if (policy === 'configured-only' && previousPolicy === 'enabled') {
        this.abortProviderUsage(provider)
      }
      if (policy === 'enabled' && (provider === 'opencode-go' || provider === 'zcode')) {
        this.providerUsageGate.clearConfiguredOnlySkipped(provider)
      }
      if (
        policy === 'configured-only' &&
        (provider === 'opencode-go' || provider === 'zcode') &&
        this.providerUsageGate.isConfiguredOnlySkipped(provider)
      ) {
        continue
      }
      if (this.state[slot] === disabledSnapshot) {
        nextState[slot] = this.providerUsageGate.takeSuspendedReading(provider)
        stateChanged = true
        reEnabled = true
      }
    }

    if (stateChanged) {
      this.updateState(nextState)
    }
    if (options.triggerRefresh !== false && reEnabled && this.shouldBackgroundPoll()) {
      if (this.isFetching) {
        if (this.getActiveWindowRefreshPlan(Date.now()).kind !== 'none') {
          this.fullFetchQueued ??= { force: false }
        }
      } else {
        void this.refreshIfWatched()
      }
    }
    return reEnabled
  }

  setAntigravityUsageEnabledResolver(resolver: AntigravityUsageEnabledResolver): void {
    this.antigravityUsageEnabledResolver = resolver
  }

  setAntigravityFetchTarget(target: LocalAccountRuntimeTarget): void {
    this.antigravityFetchTarget = target
  }

  discardAntigravityUsage(): void {
    this.antigravityUsageAbortController.abort()
    this.antigravityUsageAbortController = new AbortController()
    this.antigravityFetchGeneration += 1
    this.antigravityOnlyFetchQueued = false
    this.activeFailureStreakByProvider.antigravity = 0
    if (this.state.antigravity !== null) {
      this.updateState({ ...this.state, antigravity: null })
    }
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
  attach(mainWindow: BrowserWindow): void {
    this.detachWindowListeners?.()
    this.mainWindow = mainWindow
    const refreshOnResume = (): void => {
      void this.refreshIfWatched()
    }
    // Replacing windows must also detach the old closed listener.
    const detachWindowListeners = (): void => {
      mainWindow.removeListener('focus', refreshOnResume)
      mainWindow.removeListener('show', refreshOnResume)
      mainWindow.removeListener('restore', refreshOnResume)
      mainWindow.removeListener('closed', onClosed)
    }
    const onClosed = (): void => {
      detachWindowListeners()
      if (this.detachWindowListeners === detachWindowListeners) {
        this.detachWindowListeners = null
      }
      if (this.mainWindow === mainWindow) {
        this.mainWindow = null
      }
    }
    mainWindow.on('focus', refreshOnResume)
    mainWindow.on('show', refreshOnResume)
    mainWindow.on('restore', refreshOnResume)
    mainWindow.on('closed', onClosed)
    this.detachWindowListeners = detachWindowListeners
    // Quota probes spawn CLIs/use network; defer past first paint, then show/focus refresh.
    this.scheduleDeferredStartupRefresh()
  }

  /** Counts a paired client's usage stream so polls run without a focused window; returns its release. */
  addUsageViewer(): () => void {
    const hadViewer = this.usageViewers > 0
    this.usageViewers += 1
    if (!hadViewer) {
      // Queue a follow-up cycle only if connecting this viewer actually re-enabled a provider.
      const reEnabled = this.reconcileProviderUsage({ triggerRefresh: false })
      if (
        reEnabled &&
        this.isFetching &&
        this.getActiveWindowRefreshPlan(Date.now()).kind !== 'none'
      ) {
        this.fullFetchQueued ??= { force: false }
      }
    }
    let released = false
    return () => {
      if (!released) {
        released = true
        this.usageViewers -= 1
        if (this.usageViewers === 0) {
          this.reconcileProviderUsage()
        }
      }
    }
  }

  start(options: { fetchImmediately?: boolean } = {}): void {
    this.publicationStopped = false
    if (options.fetchImmediately !== false) {
      this.clearDeferredStartupRefresh()
      void this.fetchAll()
    } else {
      this.scheduleDeferredStartupRefresh()
      // Passive terminal usage needs account attribution even without a usage viewer.
      if (this.isProviderUsageEnabled('claude') && !this.isClaudeOAuthUsageEnabled()) {
        void this.fetchClaudeOnly({ force: true })
      }
    }
    this.startTimer()
  }

  stop(): void {
    this.publicationStopped = true
    this.abortActiveFetchCycle()
    this.clearQueuedFetches()
    this.inactiveClaudeFetching.clear()
    this.inactiveCodexFetching.clear()
    this.resolveAndClearFetchIdleWaiters()
    this.stopTimer()
    this.clearDeferredStartupRefresh()
    this.detachWindowListeners?.()
    this.detachWindowListeners = null
    this.mainWindow = null
  }

  async getState(): Promise<RateLimitState> {
    const [minimaxCookieConfigured, minimaxApiKeyConfigured, zcodePlanApiKeyConfigured] =
      await Promise.all([hasMiniMaxSessionCookie(), hasMiniMaxApiKey(), hasZcodePlanApiKey()])
    this.pruneInactiveClaudeState()
    this.pruneInactiveCodexState()
    return {
      ...this.state,
      // Filesystem-stored cookie presence keeps MiniMax visible across renderer reloads.
      minimaxCookieConfigured,
      minimaxApiKeyConfigured,
      zcodePlanApiKeyConfigured,
      opencodeGoApiKeyConfigured: this.openCodeGoApiKeyConfigured,
      grokAuthConfigured: this.grokAuthConfigured,
      cursorAuthConfigured: this.cursorAuthConfigured,
      claudeTarget: this.claudeFetchTarget,
      codexTarget: this.codexFetchTarget,
      inactiveClaudeAccounts: this.buildInactiveArray(
        this.inactiveClaudeCache,
        this.inactiveClaudeFetching
      ),
      inactiveCodexAccounts: this.buildInactiveArray(
        this.inactiveCodexCache,
        this.inactiveCodexFetching
      ),
      antigravityAccounts: []
    }
  }
}
