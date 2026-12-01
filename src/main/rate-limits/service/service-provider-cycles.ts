import { RateLimitServiceFullCycleApplication } from './service-full-cycle-application'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { randomUUID } from 'node:crypto'
import { readZcodeResetAccountId, redeemZcodeResetCredit } from '../../zcode/zcode-reset-credits'
import {
  readZcodeUsageCredentials,
  zcodeCredentialStorePath
} from '../providers/zcode/zcode-usage-credentials'

export abstract class RateLimitServiceProviderCycles extends RateLimitServiceFullCycleApplication {
  protected async runFetchCodexOnlyCycle(signal: AbortSignal): Promise<void> {
    if (signal.aborted) {
      return
    }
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
      }
      return
    }
    const codexHomePath = codexHome.homePath
    const codexProvenance = this.getCodexProvenance(codexTarget, codexHomePath)
    const previousState = this.state

    this.updateState({
      ...previousState,
      codex: this.withFetchingStatus(previousState.codex, 'codex')
    })

    const missingWslCodexHome = codexHomePath
      ? null
      : this.getMissingWslCodexHomeResult(codexTarget)
    const codex = await (
      missingWslCodexHome
        ? Promise.resolve(missingWslCodexHome)
        : import('../providers/codex/codex-fetcher').then(({ fetchCodexRateLimits }) =>
            fetchCodexRateLimits({
              codexHomePath,
              readingAccount: codexHome.readingAccount,
              networkProxySettings: this.networkProxySettingsResolver?.(),
              signal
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

    if (signal.aborted) {
      return
    }

    const latestCodexHome = await this.resolveCodexHome(codexTarget)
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
      this.trackActiveFailureStreak('codex', codex)
      this.rememberUsageReadingAccount('codex', codexTarget, codexHomePath, codexProvenance)
    }
    this.updateState({
      ...this.state,
      codex: shouldApplyCodex ? this.applyStalePolicy(codex, previousState.codex) : this.state.codex
    })
  }

  protected async runFetchClaudeOnlyCycle(
    signal: AbortSignal,
    options?: { force?: boolean }
  ): Promise<void> {
    if (signal.aborted) {
      return
    }
    // Why: automated checks must honor the endpoint's Retry-After even when live display is available.
    if (!options?.force && this.shouldSkipAutomatedFetch('claude', this.state.claude)) {
      return
    }
    const oauthEnabled = this.isClaudeOAuthUsageEnabled()
    const claudeTarget = this.claudeFetchTarget
    // Why: capture before the resolver await so an account switch during it invalidates both the snapshot and the state apply.
    const claudeGeneration = this.claudeFetchGeneration
    const claudeAuthPreparation = await this.claudeAuthPreparationResolver?.(claudeTarget)
    if (signal.aborted || claudeGeneration !== this.claudeFetchGeneration) {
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

    this.updateState({
      ...previousState,
      claude: this.withFetchingStatus(previousState.claude, 'claude')
    })

    const claude = await import('../providers/claude/claude-active-usage-fetch')
      .then(({ fetchActiveClaudeRateLimits }) =>
        fetchActiveClaudeRateLimits({
          authPreparation: claudeAuthPreparation,
          allowPtyFallback: this.shouldAllowClaudePtyFallback(claudeAuthPreparation),
          allowUsagePanelSupplement: this.shouldAllowClaudeUsagePanelSupplement(),
          networkProxySettings: this.networkProxySettingsResolver?.(),
          signal: this.claudeUsageFetchSignal(signal)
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

    if (signal.aborted) {
      return
    }

    const latestClaudeAuthPreparation = await this.claudeAuthPreparationResolver?.(claudeTarget)
    if (signal.aborted) {
      return
    }
    const latestClaudeProvenance = latestClaudeAuthPreparation?.provenance ?? 'system'
    const shouldApplyClaude =
      claudeGeneration === this.claudeFetchGeneration &&
      claudeProvenance === latestClaudeProvenance &&
      this.isSameClaudeTarget(claudeTarget, this.claudeFetchTarget)

    if (shouldApplyClaude) {
      this.trackActiveFailureStreak('claude', claude)
      const home = claudeAuthPreparation?.configDir
      this.rememberUsageReadingAccount('claude', claudeTarget, home, claudeProvenance)
    }
    this.updateState({
      ...this.state,
      claude: shouldApplyClaude
        ? this.resolveClaudeFetchApply(claude, previousState.claude)
        : this.state.claude
    })
  }

  protected async runFetchGrokOnlyCycle(signal: AbortSignal): Promise<void> {
    if (signal.aborted) {
      return
    }
    const [{ readGrokAuthSession }, { fetchGrokRateLimits }] = await Promise.all([
      import('../providers/grok/grok-auth'),
      import('../providers/grok/grok-fetcher')
    ])
    if (signal.aborted) {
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
      signal,
      authReadResult: grokAuthReadResult
    }).catch((err): ProviderRateLimits => ({
      provider: 'grok',
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error: err instanceof Error ? err.message : 'Unknown error',
      status: 'error'
    }))

    if (signal.aborted) {
      return
    }

    this.trackActiveFailureStreak('grok', grok)
    this.updateState({
      ...this.state,
      grok: this.applyStalePolicy(grok, previousState.grok)
    })
  }

  /** Spends one five-hour-window rate-limit reset; the next full cycle reads the refreshed quota. */
  protected async consumeZcodeResetOnCycles(
    resetType: 'FIVE_HOUR' | 'WEEK',
    idempotencyKey: string = randomUUID(),
    accountId?: string
  ): Promise<string> {
    const planConfig = await this.resolveZcodePlanConfig()
    if (
      planConfig.error ||
      planConfig.config.apiKey ||
      (await readZcodeUsageCredentials()).status !== 'ok'
    ) {
      throw new Error('zcode rate-limit resets require the active ZCode CLI account')
    }
    const credentialStorePath = zcodeCredentialStorePath()
    const resetAccountId = accountId ?? (await readZcodeResetAccountId(credentialStorePath))
    if (!resetAccountId) {
      throw new Error('zcode reset-credit account identity is unavailable')
    }
    await redeemZcodeResetCredit({
      credentialStorePath,
      resetType,
      idempotencyKey,
      accountId: resetAccountId
    })
    this.zcodeOpportunityPoll.nextCheckAt = 0
    return resetAccountId
  }

  protected async runFetchAntigravityOnlyCycle(
    signal: AbortSignal,
    options?: { force?: boolean }
  ): Promise<void> {
    if (signal.aborted) {
      return
    }
    if (!this.isAntigravityUsageEnabled()) {
      if (this.state.antigravity !== null) {
        this.updateState({ ...this.state, antigravity: null })
      }
      return
    }
    if (!options?.force && this.shouldSkipAutomatedFetch('antigravity', this.state.antigravity)) {
      return
    }
    const generation = this.antigravityFetchGeneration
    const target = this.antigravityFetchTarget
    const previousState = this.state
    this.updateState({
      ...previousState,
      antigravity: this.withFetchingStatus(previousState.antigravity, 'antigravity')
    })

    const antigravity = await import('../providers/antigravity/antigravity-usage-fetcher')
      .then(({ fetchAntigravityRateLimits }) => {
        if (
          signal.aborted ||
          !this.isAntigravityUsageEnabled() ||
          generation !== this.antigravityFetchGeneration
        ) {
          return null
        }
        return fetchAntigravityRateLimits({
          signal: this.antigravityUsageFetchSignal(signal),
          target,
          networkProxySettings: this.networkProxySettingsResolver?.()
        })
      })
      .catch((err): ProviderRateLimits => ({
        provider: 'antigravity',
        session: null,
        weekly: null,
        updatedAt: Date.now(),
        error: err instanceof Error ? err.message : 'Unknown error',
        status: 'error'
      }))

    if (
      !antigravity ||
      signal.aborted ||
      !this.isAntigravityUsageEnabled() ||
      generation !== this.antigravityFetchGeneration
    ) {
      return
    }
    this.trackActiveFailureStreak('antigravity', antigravity)
    this.updateState({
      ...this.state,
      antigravity: this.applyStalePolicy(antigravity, previousState.antigravity)
    })
  }
}
