import { ZCODE_PLAN_SITE_BASE_URLS } from '../../../shared/agent-accounts/usage-credentials/zcode-plan-sites'
import { RateLimitServiceFetchPolicy } from './service-fetch-policy'
import type { FetchAllCyclePrepared } from './full-cycle-prepared'
import type { GatedUsageProvider } from './service-types'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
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

export abstract class RateLimitServiceFullCyclePreparation extends RateLimitServiceFetchPolicy {
  protected async prepareFetchAllCycle(
    signal: AbortSignal,
    options?: { force?: boolean }
  ): Promise<FetchAllCyclePrepared | null> {
    if (signal.aborted) {
      return null
    }
    const providerSignals = this.providerUsageGate.captureAllSignals()
    const isBlocked = (p: GatedUsageProvider): boolean =>
      providerSignals[p].aborted || !this.isProviderUsageEnabled(p)
    const claudeDisabledAtStart = isBlocked('claude')
    const opencodePolicy = this.getProviderUsagePolicy('opencode-go')
    const zcodePolicy = this.getProviderUsagePolicy('zcode')
    const opencodePreSkipped = this.providerUsageGate.isConfiguredOnlyPreSkipped(
      'opencode-go',
      opencodePolicy,
      options?.force
    )
    const zcodePreSkipped = this.providerUsageGate.isConfiguredOnlyPreSkipped(
      'zcode',
      zcodePolicy,
      options?.force
    )
    const credentialGenerations = [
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
    const codexHome = isBlocked('codex')
      ? { skip: true, homePath: null }
      : await this.resolveCodexHome(codexTarget)
    const openCodeGoConfig =
      opencodePreSkipped || isBlocked('opencode-go')
        ? EMPTY_OPENCODE_GO_CONFIG
        : await this.resolveOpenCodeGoConfig()
    const {
      sessionCookie: cookie,
      workspaceIdOverride,
      apiKey: openCodeGoApiKey,
      apiKeyError: openCodeGoApiKeyError,
      apiKeyReadSkipped: openCodeGoApiKeyReadSkipped
    } = openCodeGoConfig
    const opencodeHasConfiguredCredential =
      Boolean(cookie.trim()) ||
      Boolean(openCodeGoApiKey.trim()) ||
      openCodeGoApiKeyError !== null ||
      openCodeGoApiKeyReadSkipped
    const opencodeSkippedAtPrep = this.providerUsageGate.settleConfiguredOnlySkip(
      'opencode-go',
      opencodePolicy,
      opencodePreSkipped,
      opencodeHasConfiguredCredential
    )
    const miniMaxConfigResult = isBlocked('minimax')
      ? EMPTY_MINIMAX_CONFIG_RESULT
      : await this.resolveMiniMaxConfig()
    const zcodePlanConfigResult =
      zcodePreSkipped || isBlocked('zcode')
        ? EMPTY_ZCODE_PLAN_CONFIG_RESULT
        : await this.resolveZcodePlanConfig()
    const zcodePlanApiKey = zcodePlanConfigResult.config.apiKey
    const zcodeHasConfiguredCredential =
      Boolean(zcodePlanApiKey) || zcodePlanConfigResult.error !== null
    const zcodeSkippedAtPrep = this.providerUsageGate.settleConfiguredOnlySkip(
      'zcode',
      zcodePolicy,
      zcodePreSkipped,
      zcodeHasConfiguredCredential
    )
    const grokAuthReadResult = isBlocked('grok')
      ? null
      : (await import('../providers/grok/grok-auth')).readGrokAuthSession()
    if (signal.aborted) {
      return null
    }
    const claudeDisabled = claudeDisabledAtStart || isBlocked('claude')
    const codexDisabled = isBlocked('codex')
    const opencodeSkipped = opencodeSkippedAtPrep || isBlocked('opencode-go')
    const miniMaxDisabled = isBlocked('minimax')
    const grokDisabled = isBlocked('grok')
    const cursorDisabled = isBlocked('cursor')
    const zcodeSkipped = zcodeSkippedAtPrep || isBlocked('zcode')
    const codexFetchGated = codexDisabled || codexHome.skip
    const codexHomePath = codexHome.homePath
    const codexProvenance = codexFetchGated
      ? null
      : this.getCodexProvenance(codexTarget, codexHomePath)
    if (
      claudeGeneration !== this.claudeFetchGeneration ||
      codexGeneration !== this.codexFetchGeneration ||
      credentialGenerations.some(
        (generation, index) =>
          generation !==
          [this.opencodeFetchGeneration, this.minimaxFetchGeneration, this.zcodeFetchGeneration][
            index
          ]
      )
    ) {
      // Retry through the existing queue with current account homes and credentials.
      this.fullFetchQueued ??= { force: options?.force ?? false }
      return null
    }
    // Preserve live usage received while credentials were loading.
    const previousState = this.state
    const codexStateBeforeFetch =
      previousState.codex?.status === 'fetching' ? null : previousState.codex
    // Probe auth during fetch, not hot renderer/mobile getState calls.
    if (grokAuthReadResult) {
      this.grokAuthConfigured = grokAuthReadResult.status === 'ok'
    }
    // Config changes discard old-account usage; hash credentials because only identity changes matter.
    const nextOpencodeHash = opencodeSkipped ? null : hashOpenCodeGoConfig(openCodeGoConfig)
    const opencodeConfigChanged =
      nextOpencodeHash !== null && nextOpencodeHash !== this.lastOpencodeConfigHash
    if (opencodeConfigChanged) {
      this.lastOpencodeConfigHash = nextOpencodeHash
      this.opencodeFetchGeneration += 1
    }
    const opencodeGeneration = this.opencodeFetchGeneration
    const nextMiniMaxHash = miniMaxDisabled ? null : hashMiniMaxConfig(miniMaxConfigResult)
    const miniMaxConfigChanged =
      nextMiniMaxHash !== null && nextMiniMaxHash !== this.lastMiniMaxConfigHash
    if (miniMaxConfigChanged) {
      this.lastMiniMaxConfigHash = nextMiniMaxHash
      this.minimaxFetchGeneration += 1
    }
    const miniMaxGeneration = this.minimaxFetchGeneration
    const nextZcodeHash = zcodeSkipped ? null : hashZcodePlanConfig(zcodePlanConfigResult)
    const zcodeConfigChanged = nextZcodeHash !== null && nextZcodeHash !== this.lastZcodeConfigHash
    if (zcodeConfigChanged) {
      this.lastZcodeConfigHash = nextZcodeHash
      this.zcodeFetchGeneration += 1
    }
    const zcodeGeneration = this.zcodeFetchGeneration
    const zcodePlanCredential = zcodePlanApiKey
      ? {
          apiKey: zcodePlanApiKey,
          baseUrl: ZCODE_PLAN_SITE_BASE_URLS[zcodePlanConfigResult.config.site]
        }
      : null
    const startSlot = (
      skipped: boolean,
      p: GatedUsageProvider,
      prev: typeof previousState.claude,
      reset = false
    ) =>
      skipped ? providerDisabledUsageSnapshot(p) : this.withFetchingStatus(reset ? null : prev, p)
    this.updateState({
      ...previousState,
      claude: this.claudeStateAtCycleStart(previousState.claude),
      // A gated slot makes no attempt and cannot settle a fetching chip.
      codex: codexDisabled
        ? providerDisabledUsageSnapshot('codex')
        : codexFetchGated
          ? codexStateBeforeFetch
          : this.withFetchingStatus(previousState.codex, 'codex'),
      opencodeGo: startSlot(
        opencodeSkipped,
        'opencode-go',
        previousState.opencodeGo,
        opencodeConfigChanged
      ),
      kimi: this.withFetchingStatus(previousState.kimi, 'kimi'),
      minimax: startSlot(miniMaxDisabled, 'minimax', previousState.minimax, miniMaxConfigChanged),
      grok: startSlot(grokDisabled, 'grok', previousState.grok),
      cursor: startSlot(cursorDisabled, 'cursor', previousState.cursor),
      zcode: startSlot(zcodeSkipped, 'zcode', previousState.zcode, zcodeConfigChanged)
    })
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
    const { resultsPromise, grokResultPromise, cursorResultPromise, zcodeResultPromise } =
      startFullCycleProviderFetches({
        force: options?.force,
        previousState,
        fetchSignal: (provider) => this.providerUsageFetchSignal(provider, signal),
        claudeFetchSignal: this.claudeUsageFetchSignal(signal),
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
        openCodeGoApiKey,
        openCodeGoCookie: cookie,
        openCodeGoWorkspaceIdOverride: workspaceIdOverride,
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
            openCodeGoApiKeyError !== null ||
            openCodeGoApiKeyReadSkipped
        },
        fetchKimi: () => this.fetchKimiWithResolvedHome(),
        miniMaxDisabled,
        miniMaxConfigResult,
        grokDisabled,
        grokAuthReadResult,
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
    applyOpenCodeGoApiKeyErrorFallback(opencodeGoResult, opencodeSkipped, openCodeGoApiKeyError)
    return {
      claudeTarget,
      claudeGeneration,
      claudeAuthPreparation,
      claudeProvenance,
      claudeDisabled,
      codexTarget,
      previousState,
      codexFetchGated,
      codexDisabled,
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
      cursorDisabled,
      zcodeConfigChanged,
      zcodeGeneration,
      zcodeSkipped,
      claudeFetchGated,
      providerSignals,
      results: [claudeResult, codexResult, opencodeGoResult, kimiResult, miniMaxResult],
      grokResultPromise,
      cursorResultPromise,
      zcodeResultPromise
    }
  }
}
