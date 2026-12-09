import { prepareOllamaResultPromise } from '../../ollama/ollama-usage-cycle-preparation'
import { RateLimitServiceAntigravityAccounts } from './service-antigravity-accounts'
import { readGrokAuthSession } from '../providers/grok/grok-auth'
import type { FetchAllCyclePrepared } from './full-cycle-prepared'
import type { GatedUsageProvider } from './service-types'
import { buildFullCycleStartState, resolveZcodePlanCredential } from './full-cycle-start-state'
import {
  hasOpenCodeGoConfiguredCredential,
  hasZcodeConfiguredCredential
} from './provider-usage-gate'
import {
  applyOpenCodeGoApiKeyErrorFallback,
  EMPTY_MINIMAX_CONFIG_RESULT,
  EMPTY_OPENCODE_GO_CONFIG,
  EMPTY_ZCODE_PLAN_CONFIG_RESULT,
  hashMiniMaxConfig,
  hashOpenCodeGoConfig,
  hashZcodePlanConfig,
  startFullCycleProviderFetches
} from './service-full-cycle-fetchers'

export abstract class RateLimitServiceFullCyclePreparation extends RateLimitServiceAntigravityAccounts {
  protected async prepareFetchAllCycle(
    signal: AbortSignal,
    options?: { force?: boolean }
  ): Promise<FetchAllCyclePrepared | null> {
    if (signal.aborted) {
      return null
    }
    const providerSignals = this.providerUsageGate.captureAllSignals()
    const force = options?.force === true
    const isBlocked = (p: GatedUsageProvider): boolean =>
      providerSignals[p].aborted || !this.isProviderUsageEnabled(p)
    const claudeDisabledAtStart = isBlocked('claude')
    const [opencodeGen0, miniMaxGen0, zcodeGen0] = [
      this.opencodeFetchGeneration,
      this.minimaxFetchGeneration,
      this.zcodeFetchGeneration
    ]
    // Capture identities before awaits so a switch cannot reattribute the old credentials.
    const claudeTarget = this.claudeFetchTarget
    const claudeGeneration = this.claudeFetchGeneration
    const claudeAuthPreparation = claudeDisabledAtStart
      ? undefined
      : await this.claudeAuthPreparationResolver?.(claudeTarget)
    if (signal.aborted) {
      return null
    }
    if (!claudeDisabledAtStart && !isBlocked('claude')) {
      this.rememberClaudeAuthSnapshot(claudeAuthPreparation, claudeGeneration, claudeTarget)
    }
    const claudeProvenance = claudeAuthPreparation?.provenance ?? 'system'
    const codexTarget = this.codexFetchTarget
    const codexGeneration = this.codexFetchGeneration
    // Gate only Codex, never siblings, when its runtime is skipped (#STA-4422).
    const codexDisabledBeforeProbe = isBlocked('codex')
    const codexHome = codexDisabledBeforeProbe
      ? { skip: true, homePath: null }
      : await this.resolveCodexHome(codexTarget)
    const codexGateAt = !codexDisabledBeforeProbe && codexHome.skip ? Date.now() : null
    if (signal.aborted) {
      return null
    }
    // Evaluate configured-only policies right before each probe so mid-prep changes take effect.
    const shouldSkipProbe = (provider: 'opencode-go' | 'zcode'): boolean =>
      providerSignals[provider].aborted ||
      this.providerUsageGate.isConfiguredOnlyPreSkipped(
        provider,
        this.providerUsageGate.getPolicy(provider, this.usageViewers > 0),
        force
      )
    const opencodeBlockedBeforeProbe = shouldSkipProbe('opencode-go')
    const openCodeGoConfig = opencodeBlockedBeforeProbe
      ? EMPTY_OPENCODE_GO_CONFIG
      : await this.resolveOpenCodeGoConfig()
    if (signal.aborted) {
      return null
    }
    const miniMaxConfigResult = isBlocked('minimax')
      ? EMPTY_MINIMAX_CONFIG_RESULT
      : await this.resolveMiniMaxConfig()
    if (signal.aborted) {
      return null
    }
    const zcodeBlockedBeforeProbe = shouldSkipProbe('zcode')
    const zcodePlanConfigResult = zcodeBlockedBeforeProbe
      ? EMPTY_ZCODE_PLAN_CONFIG_RESULT
      : await this.resolveZcodePlanConfig()
    if (signal.aborted) {
      return null
    }
    if (
      claudeGeneration !== this.claudeFetchGeneration ||
      codexGeneration !== this.codexFetchGeneration ||
      opencodeGen0 !== this.opencodeFetchGeneration ||
      miniMaxGen0 !== this.minimaxFetchGeneration ||
      zcodeGen0 !== this.zcodeFetchGeneration
    ) {
      // Retry through the existing queue with current account homes and credentials.
      this.fullFetchQueued ??= { force: options?.force ?? false }
      return null
    }
    const settleCredentialProbe = (
      provider: 'opencode-go' | 'zcode',
      skipped: boolean,
      hasCredential: boolean
    ): boolean =>
      !skipped &&
      !isBlocked(provider) &&
      this.providerUsageGate.settleConfiguredOnlySkip(
        provider,
        this.usageViewers > 0,
        hasCredential
      )
    const opencodeMissingCredential = settleCredentialProbe(
      'opencode-go',
      opencodeBlockedBeforeProbe,
      hasOpenCodeGoConfiguredCredential(openCodeGoConfig)
    )
    const zcodeMissingCredential = settleCredentialProbe(
      'zcode',
      zcodeBlockedBeforeProbe,
      hasZcodeConfiguredCredential(zcodePlanConfigResult)
    )
    const claudeDisabled = claudeDisabledAtStart || isBlocked('claude')
    const codexDisabled = isBlocked('codex')
    const opencodeSkipped =
      opencodeBlockedBeforeProbe || opencodeMissingCredential || isBlocked('opencode-go')
    const miniMaxDisabled = isBlocked('minimax')
    const grokDisabled = isBlocked('grok')
    const grokAuthReadResult = grokDisabled ? null : readGrokAuthSession()
    const geminiDisabled = isBlocked('gemini')
    const cursorDisabled = isBlocked('cursor')
    const zcodeSkipped = zcodeBlockedBeforeProbe || zcodeMissingCredential || isBlocked('zcode')
    const codexFetchGated = codexDisabled || codexHome.skip
    const codexHomePath = codexHome.homePath
    const codexProvenance = codexFetchGated
      ? null
      : this.getCodexProvenance(codexTarget, codexHomePath)
    // Preserve live usage received while credentials were loading.
    const previousState = this.state
    const codexStateBeforeFetch =
      previousState.codex?.status === 'fetching' ? null : previousState.codex
    // Probe auth during fetch, not hot renderer/mobile getState calls.
    if (grokAuthReadResult) {
      this.grokAuthConfigured = grokAuthReadResult.status === 'ok'
    }
    const nextOpencodeHash = opencodeSkipped ? null : hashOpenCodeGoConfig(openCodeGoConfig)
    const opencodeConfigChanged =
      nextOpencodeHash !== null && nextOpencodeHash !== this.lastOpencodeConfigHash
    if (opencodeConfigChanged) {
      this.lastOpencodeConfigHash = nextOpencodeHash
      this.opencodeFetchGeneration += 1
    }
    const nextMiniMaxHash = miniMaxDisabled ? null : hashMiniMaxConfig(miniMaxConfigResult)
    const miniMaxConfigChanged =
      nextMiniMaxHash !== null && nextMiniMaxHash !== this.lastMiniMaxConfigHash
    if (miniMaxConfigChanged) {
      this.lastMiniMaxConfigHash = nextMiniMaxHash
      this.minimaxFetchGeneration += 1
    }
    const nextZcodeHash = zcodeSkipped ? null : hashZcodePlanConfig(zcodePlanConfigResult)
    const zcodeConfigChanged = nextZcodeHash !== null && nextZcodeHash !== this.lastZcodeConfigHash
    if (zcodeConfigChanged) {
      this.lastZcodeConfigHash = nextZcodeHash
      this.zcodeFetchGeneration += 1
    }
    const [opencodeGeneration, miniMaxGeneration, zcodeGeneration] = [
      this.opencodeFetchGeneration,
      this.minimaxFetchGeneration,
      this.zcodeFetchGeneration
    ]
    const zcodePlanCredential = resolveZcodePlanCredential(zcodePlanConfigResult)
    this.updateState(
      buildFullCycleStartState({
        previousState,
        claude: claudeDisabled
          ? previousState.claude
          : this.claudeStateAtCycleStart(previousState.claude),
        codexDisabled,
        codexFetchGated,
        codexStateBeforeFetch,
        opencodeSkipped,
        opencodeMissingCredential,
        opencodeConfigChanged,
        miniMaxDisabled,
        miniMaxConfigChanged,
        grokDisabled,
        geminiDisabled,
        cursorDisabled,
        zcodeSkipped,
        zcodeMissingCredential,
        zcodeConfigChanged,
        withFetchingStatus: (limits, provider) => this.withFetchingStatus(limits, provider)
      })
    )
    this.updateState({
      ...this.state,
      ollama: this.withFetchingStatus(this.state.ollama, 'ollama')
    })
    const ollamaResultPromise = prepareOllamaResultPromise(signal)
    const missingWslCodexHome =
      codexFetchGated || codexHomePath ? null : this.getMissingWslCodexHomeResult(codexTarget)
    // Live display does not waive automated Retry-After gates.
    const claudeFetchGated =
      claudeDisabled ||
      !this.isClaudeOAuthUsageEnabled() ||
      claudeGeneration !== this.claudeFetchGeneration ||
      (!options?.force && this.shouldSkipAutomatedFetch('claude', previousState.claude))
    // A Retry-After hold can expire during preparation, so pace the read from here.
    if (
      !claudeFetchGated &&
      !options?.force &&
      previousState.claude?.usageMetadata?.retryAtMs !== undefined
    ) {
      this.lastActiveFailureRetryAtByProvider.claude = Date.now()
    }
    const { resultsPromise, ...siblingResultPromises } = startFullCycleProviderFetches({
      force,
      previousState,
      cycleSignal: signal,
      providerSignals,
      claudeFetchSignal: AbortSignal.any([
        signal,
        this.claudeUsageAbortController.signal,
        providerSignals.claude
      ]),
      networkProxySettings: this.networkProxySettingsResolver?.(),
      claudeDisabled,
      claudeFetchGated,
      claudeAuthPreparation,
      allowClaudePtyFallback: this.shouldAllowClaudePtyFallback(claudeAuthPreparation),
      allowClaudeUsagePanelSupplement: this.shouldAllowClaudeUsagePanelSupplement(),
      codexDisabled,
      codexFetchGated,
      codexHomePath,
      codexReadingAccount: codexHome.readingAccount,
      missingWslCodexHome,
      opencodeSkipped,
      openCodeGoApiKey: openCodeGoConfig.apiKey,
      openCodeGoCookie: openCodeGoConfig.sessionCookie,
      openCodeGoWorkspaceIdOverride: openCodeGoConfig.workspaceIdOverride,
      onOpenCodeGoApiKeyResolved: (resolution) => {
        // A credential change invalidates stale in-flight presence results.
        if (
          opencodeGeneration !== this.opencodeFetchGeneration ||
          providerSignals['opencode-go'].aborted
        ) {
          return
        }
        // An undecryptable or briefly unreadable saved key still counts, so the bar stays up.
        this.openCodeGoApiKeyConfigured =
          resolution.status === 'found' ||
          openCodeGoConfig.apiKeyError !== null ||
          openCodeGoConfig.apiKeyReadSkipped
      },
      fetchKimi: () => this.fetchKimiWithResolvedHome(),
      miniMaxDisabled,
      miniMaxConfigResult,
      grokDisabled,
      grokAuthReadResult,
      geminiDisabled,
      geminiCliOAuthEnabled: this.geminiCliOAuthEnabledResolver?.() ?? false,
      cursorDisabled,
      onCursorAuthConfigured: (configured) => {
        this.cursorAuthConfigured = configured
      },
      zcodeSkipped,
      zcodePlanConfigResult,
      zcodePlanCredential
    })
    const [claudeResult, codexResult, opencodeGoResult, kimiResult, miniMaxResult] =
      await resultsPromise
    if (signal.aborted) {
      return null
    }
    applyOpenCodeGoApiKeyErrorFallback(
      opencodeGoResult,
      opencodeSkipped,
      openCodeGoConfig.apiKeyError
    )
    return {
      ollamaResultPromise,
      ollamaGeneration: this.ollamaFetchGeneration,
      claudeTarget,
      claudeGeneration,
      claudeAuthPreparation,
      claudeProvenance,
      codexTarget,
      previousState,
      codexFetchGated,
      codexGateAt,
      codexStateBeforeFetch,
      codexProvenance,
      codexHomePath,
      codexGeneration,
      opencodeConfigChanged,
      opencodeGeneration,
      opencodeSkipped,
      miniMaxConfigChanged,
      miniMaxGeneration,
      miniMaxDisabled,
      grokDisabled,
      geminiDisabled,
      cursorDisabled,
      zcodeConfigChanged,
      zcodeGeneration,
      zcodeSkipped,
      claudeFetchGated,
      providerSignals,
      results: [claudeResult, codexResult, opencodeGoResult, kimiResult, miniMaxResult],
      ...siblingResultPromises
    }
  }
}
