import { RateLimitServiceFullCycleApplication } from './service-full-cycle-application'
import { runKimiOnlyUsageCycle } from './service-kimi-usage-fetch'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { isIdenticalClaudeObservation } from './service-claude-freshness'
import type { AntigravityFetchOptions } from './antigravity-reading-fetch'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

export abstract class RateLimitServiceProviderCycles extends RateLimitServiceFullCycleApplication {
  protected async runFetchCodexOnlyCycle(
    signal: AbortSignal,
    options?: { allowDisabled?: boolean }
  ): Promise<void> {
    if (signal.aborted) {
      return
    }
    const allowDisabled = options?.allowDisabled === true
    if (!allowDisabled && !this.isProviderUsageEnabled('codex')) {
      this.updateState({ ...this.state, codex: providerDisabledUsageSnapshot('codex') })
      return
    }
    const codexProviderSignal = this.providerUsageAbortSignal('codex')
    const codexSignal = allowDisabled ? signal : AbortSignal.any([signal, codexProviderSignal])
    const codexTarget = this.codexFetchTarget
    const codexGeneration = this.codexFetchGeneration
    const codexHome = await this.resolveCodexHome(codexTarget)
    // Why: return before the "fetching" mark — a skipped cycle never settles it (#STA-4422).
    if (codexHome.skip) {
      if (
        codexGeneration === this.codexFetchGeneration &&
        this.state.codex?.status === 'fetching'
      ) {
        this.updateState({ ...this.state, codex: null })
      } else if (this.state.codex?.status === 'error') {
        this.trackActiveFailureStreak('codex', this.state.codex)
      }
      return
    }
    if (!allowDisabled && (codexProviderSignal.aborted || !this.isProviderUsageEnabled('codex'))) {
      return
    }
    const codexHomePath = codexHome.homePath
    const codexProvenance = this.getCodexProvenance(codexTarget, codexHomePath)
    const previousState = this.state

    this.updateState({
      ...previousState,
      codex: this.withFetchingStatus(previousState.codex, 'codex')
    })

    await this.watchHostCredential('codex', codexTarget.runtime, codexHomePath, codexSignal)
    if (
      signal.aborted ||
      (!allowDisabled && (codexProviderSignal.aborted || !this.isProviderUsageEnabled('codex')))
    ) {
      return
    }
    const missingWslCodexHome = codexHomePath
      ? null
      : this.getMissingWslCodexHomeResult(codexTarget)
    const codex = await (
      missingWslCodexHome
        ? Promise.resolve(missingWslCodexHome)
        : import('../providers/codex/codex-fetcher').then(({ fetchCodexRateLimits }) =>
            codexSignal.aborted
              ? providerDisabledUsageSnapshot('codex')
              : fetchCodexRateLimits({
                  codexHomePath,
                  readingAccount: codexHome.readingAccount,
                  networkProxySettings: this.networkProxySettingsResolver?.(),
                  signal: codexSignal
                })
          )
    ).catch((err): ProviderRateLimits => ({
      provider: 'codex',
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error: err instanceof Error ? err.message : 'Unknown error',
      status: 'error'
    }))

    if (
      signal.aborted ||
      (!allowDisabled && (codexProviderSignal.aborted || !this.isProviderUsageEnabled('codex')))
    ) {
      return
    }

    const latestCodexHome = await this.resolveCodexHome(codexTarget)
    if (
      signal.aborted ||
      (!allowDisabled && (codexProviderSignal.aborted || !this.isProviderUsageEnabled('codex')))
    ) {
      return
    }
    if (latestCodexHome.skip && codexGeneration === this.codexFetchGeneration) {
      this.updateState({
        ...this.state,
        codex: previousState.codex?.status === 'fetching' ? null : previousState.codex
      })
      return
    }
    const shouldApplyCodex =
      !latestCodexHome.skip &&
      codexGeneration === this.codexFetchGeneration &&
      codexProvenance === this.getCodexProvenance(codexTarget, latestCodexHome.homePath)

    if (shouldApplyCodex) {
      this.trackWatchedProviderSettlement('codex', codex)
      this.rememberUsageReadingAccount('codex', codexTarget, codexHomePath, codexProvenance)
    }
    this.updateState({
      ...this.state,
      codex: shouldApplyCodex ? this.applyStalePolicy(codex, previousState.codex) : this.state.codex
    })
  }

  protected runFetchClaudeOnlyCycle(
    signal: AbortSignal,
    options?: { force?: boolean; explicit?: boolean; allowDisabled?: boolean; requestedAt?: number }
  ): Promise<void> {
    if (signal.aborted) {
      return Promise.resolve()
    }
    const allowDisabled = options?.allowDisabled === true
    if (!allowDisabled && !this.isProviderUsageEnabled('claude')) {
      this.updateState({ ...this.state, claude: providerDisabledUsageSnapshot('claude') })
      return Promise.resolve()
    }
    // Why: automated checks must honor the endpoint's Retry-After even when live display is available.
    if (!options?.force && this.shouldSkipAutomatedFetch('claude', this.state.claude)) {
      return Promise.resolve()
    }
    const active = { ...this.claudeScope(), explicit: options?.explicit === true, allowDisabled }
    this.activeClaudeCycle = active
    return this.executeClaudeOnlyCycle(signal, allowDisabled, options).finally(
      () => void (this.activeClaudeCycle === active && (this.activeClaudeCycle = null))
    )
  }

  private async executeClaudeOnlyCycle(
    signal: AbortSignal,
    allowDisabled: boolean,
    options?: { explicit?: boolean; requestedAt?: number }
  ): Promise<void> {
    const claudeProviderSignal = this.providerUsageAbortSignal('claude')
    const claudeSignal = allowDisabled
      ? AbortSignal.any([signal, this.claudeUsageAbortController.signal])
      : AbortSignal.any([signal, this.claudeUsageAbortController.signal, claudeProviderSignal])
    const oauthEnabled = this.isClaudeOAuthUsageEnabled()
    const claudeTarget = this.claudeFetchTarget
    const claudeGeneration = this.claudeFetchGeneration
    const isAborted = () =>
      signal.aborted ||
      (!allowDisabled && (claudeProviderSignal.aborted || !this.isProviderUsageEnabled('claude')))
    const claudeAuthPreparation = await this.claudeAuthPreparationResolver?.(claudeTarget)
    if (isAborted() || claudeGeneration !== this.claudeFetchGeneration) {
      return
    }
    this.rememberClaudeAuthSnapshot(claudeAuthPreparation, claudeGeneration, claudeTarget)
    // After the snapshot: statusLine posts are dropped until one names the selected account.
    if (!oauthEnabled || !this.isClaudeOAuthUsageEnabled()) {
      this.updateState({ ...this.state, claude: this.claudeUsageWithoutOAuth() })
      return
    }
    const claudeProvenance = claudeAuthPreparation?.provenance ?? 'system'
    const previousState = this.state
    const startClaude = this.withFetchingStatus(previousState.claude, 'claude')
    void (
      startClaude !== previousState.claude &&
      this.updateState({ ...previousState, claude: startClaude })
    )
    const watchDir = this.claudeWatchConfigDir(claudeAuthPreparation)
    await this.watchHostCredential('claude', claudeTarget.runtime, watchDir, claudeSignal)
    if (isAborted()) {
      return
    }
    const claude = await import('../providers/claude/claude-active-usage-fetch')
      .then(({ fetchActiveClaudeRateLimits }) =>
        claudeSignal.aborted
          ? providerDisabledUsageSnapshot('claude')
          : fetchActiveClaudeRateLimits({
              authPreparation: claudeAuthPreparation,
              allowPtyFallback: this.shouldAllowClaudePtyFallback(claudeAuthPreparation),
              allowUsagePanelSupplement: this.shouldAllowClaudeUsagePanelSupplement(),
              networkProxySettings: this.networkProxySettingsResolver?.(),
              explicit: options?.explicit === true,
              requestedAt: options?.requestedAt,
              previousReading: previousState.claude,
              signal: claudeSignal
            })
      )
      .catch((err): ProviderRateLimits => ({
        provider: 'claude',
        session: null,
        weekly: null,
        updatedAt: Date.now(),
        error: err instanceof Error ? err.message : 'Unknown error',
        status: 'error'
      }))
    if (isAborted()) {
      return
    }
    const latestClaudeAuthPreparation = await this.claudeAuthPreparationResolver?.(claudeTarget)
    if (isAborted()) {
      return
    }
    const latestClaudeProvenance = latestClaudeAuthPreparation?.provenance ?? 'system'
    const shouldApplyClaude =
      claudeGeneration === this.claudeFetchGeneration &&
      claudeProvenance === latestClaudeProvenance &&
      this.isSameClaudeTarget(claudeTarget, this.claudeFetchTarget)
    if (shouldApplyClaude) {
      const nextClaude = this.resolveClaudeFetchApply(claude, previousState.claude)
      this.trackWatchedProviderSettlement('claude', claude)
      this.rememberUsageReadingAccount(
        'claude',
        claudeTarget,
        claudeAuthPreparation?.configDir,
        claudeProvenance
      )
      if (!isIdenticalClaudeObservation(this.state.claude, nextClaude)) {
        this.updateState({ ...this.state, claude: nextClaude })
      }
    }
  }

  protected async runFetchGrokOnlyCycle(
    signal: AbortSignal,
    options?: { force?: boolean }
  ): Promise<void> {
    if (signal.aborted) {
      return
    }
    if (!options?.force && !this.isProviderUsageEnabled('grok')) {
      return
    }
    const grokProviderSignal = this.providerUsageAbortSignal('grok')
    const grokSignal = options?.force ? signal : AbortSignal.any([signal, grokProviderSignal])
    const [{ readGrokAuthSession }, { fetchGrokRateLimits }] = await Promise.all([
      import('../providers/grok/grok-auth'),
      import('../providers/grok/grok-fetcher')
    ])
    if (
      signal.aborted ||
      (!options?.force && (grokProviderSignal.aborted || !this.isProviderUsageEnabled('grok')))
    ) {
      return
    }
    const previousState = this.state
    const grokAuthReadResult = readGrokAuthSession()
    this.grokAuthConfigured = grokAuthReadResult.status === 'ok'

    this.updateState({
      ...previousState,
      grok: this.withFetchingStatus(previousState.grok, 'grok')
    })

    const grok = await fetchGrokRateLimits({
      signal: grokSignal,
      authReadResult: grokAuthReadResult
    }).catch((err): ProviderRateLimits => ({
      provider: 'grok',
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error: err instanceof Error ? err.message : 'Unknown error',
      status: 'error'
    }))

    if (
      signal.aborted ||
      (!options?.force && (grokProviderSignal.aborted || !this.isProviderUsageEnabled('grok')))
    ) {
      return
    }

    this.trackActiveFailureStreak('grok', grok)
    this.updateState({
      ...this.state,
      grok: this.applyStalePolicy(grok, previousState.grok)
    })
  }

  protected runFetchKimiOnlyCycle(
    signal: AbortSignal,
    options?: { allowDisabled?: boolean }
  ): Promise<void> {
    return runKimiOnlyUsageCycle(
      {
        isEnabled: () => this.isProviderUsageEnabled('kimi'),
        providerSignal: () => this.providerUsageAbortSignal('kimi'),
        getCurrent: () => this.state.kimi,
        withFetchingStatus: (prev) => this.withFetchingStatus(prev, 'kimi'),
        fetchKimi: (kimiSignal) => this.fetchKimiWithResolvedHome(kimiSignal),
        applyStalePolicy: (fresh, prev) => this.applyStalePolicy(fresh, prev),
        onBeforeFetch: (kimi) => {
          this.lastActiveFailureRetryAtByProvider.kimi = Date.now()
          this.updateState({ ...this.state, kimi })
        },
        onSettled: (kimi) => this.trackWatchedProviderSettlement('kimi', kimi),
        onApplied: (kimi) => this.updateState({ ...this.state, kimi })
      },
      signal,
      options
    )
  }

  protected runFetchAntigravityOnlyCycle(
    signal: AbortSignal,
    options?: AntigravityFetchOptions
  ): Promise<void> {
    return this.runAntigravityUsageFetchCycle(signal, options)
  }
}
