import { RateLimitServiceFullCycleProbes } from './service-full-cycle-probes'
import { readGrokAuthSession } from '../providers/grok/grok-auth'
import type { FetchAllCyclePrepared } from './full-cycle-prepared'
import { buildFullCycleStartState, resolveZcodePlanCredential } from './full-cycle-start-state'
import {
  hasOpenCodeGoConfiguredCredential,
  hasZcodeConfiguredCredential
} from './provider-usage-gate'
import {
  applyOpenCodeGoApiKeyErrorFallback,
  hashMiniMaxConfig,
  hashOpenCodeGoConfig,
  hashZcodePlanConfig,
  startFullCycleProviderFetches
} from './service-full-cycle-fetchers'

export abstract class RateLimitServiceFullCyclePreparation extends RateLimitServiceFullCycleProbes {
  protected async prepareFetchAllCycle(
    signal: AbortSignal,
    options?: { force?: boolean }
  ): Promise<FetchAllCyclePrepared | null> {
    if (signal.aborted) {
      return null
    }
    const probe = await this.probeFullCycleConfigs(signal, options)
    if (probe === null) {
      return null
    }
    const {
      providerSignals,
      force,
      isBlocked,
      claudeDisabledAtStart,
      claudeTarget,
      claudeGeneration,
      claudeAuthPreparation,
      claudeProvenance,
      codexTarget,
      codexGeneration,
      codexHome,
      codexGateAt,
      opencodeBlockedBeforeProbe,
      openCodeGoConfig,
      miniMaxConfigResult,
      zcodeBlockedBeforeProbe,
      zcodePlanConfigResult
    } = probe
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
    const cursorDisabled = isBlocked('cursor')
    const zcodeSkipped = zcodeBlockedBeforeProbe || zcodeMissingCredential || isBlocked('zcode')
    const codexFetchGated = codexDisabled || codexHome.skip
    const codexHomePath = codexHome.homePath
    const codexProvenance = codexFetchGated
      ? null
      : this.getCodexProvenance(codexTarget, codexHomePath)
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
    const { isKimchiUsageCredentialCurrent } =
      await import('../providers/kimchi/kimchi-usage-credentials')
    const kimchiRetryState = this.state.kimchi
    const kimchiFetchGated =
      !options?.force &&
      this.isRetryAfterActive(kimchiRetryState) &&
      (await isKimchiUsageCredentialCurrent(kimchiRetryState)) &&
      this.state.kimchi === kimchiRetryState
    // Preserve live usage received while credentials were loading.
    const previousState = this.state
    const codexStateBeforeFetch =
      previousState.codex?.status === 'fetching' ? null : previousState.codex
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
        cursorDisabled,
        zcodeSkipped,
        zcodeMissingCredential,
        zcodeConfigChanged,
        kimchiFetchGated,
        withFetchingStatus: (limits, provider) => this.withFetchingStatus(limits, provider)
      })
    )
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
        cursorDisabled,
        onCursorAuthConfigured: (configured) => {
          this.cursorAuthConfigured = configured
        },
        zcodeSkipped,
        zcodePlanConfigResult,
        zcodePlanCredential
      })
    const kimchiResultPromise = (
      kimchiFetchGated && previousState.kimchi !== null
        ? Promise.resolve(previousState.kimchi)
        : import('../providers/kimchi/kimchi-fetcher').then(({ fetchKimchiRateLimits }) =>
            fetchKimchiRateLimits({ signal })
          )
    ).then(
      (value) => ({ status: 'fulfilled', value }) as const,
      (reason) => ({ status: 'rejected', reason }) as const
    )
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
      cursorDisabled,
      zcodeConfigChanged,
      zcodeGeneration,
      zcodeSkipped,
      claudeFetchGated,
      kimchiFetchGated,
      providerSignals,
      results: [claudeResult, codexResult, opencodeGoResult, kimiResult, miniMaxResult],
      grokResultPromise,
      cursorResultPromise,
      kimchiResultPromise,
      zcodeResultPromise
    }
  }
}
