import { RateLimitServiceFullCycleProbes } from './service-full-cycle-probes'
import { readGrokAuthSession } from '../providers/grok/grok-auth'
import type { FetchAllCyclePrepared } from './full-cycle-prepared'
import { buildFullCycleStartState, resolveZcodePlanCredential } from './full-cycle-start-state'
import {
  hasOpenCodeGoConfiguredCredential,
  hasZcodeConfiguredCredential
} from './provider-usage-gate'
import * as fetchers from './service-full-cycle-fetchers'
import { applyOpenCodeGoApiKeyErrorFallback } from './opencode-go-credential-fallback'
import { hasUsageData } from '../../../shared/agent-usage/display/usage-provider-windows'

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
    const kimiDisabled = isBlocked('kimi')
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
    if (grokAuthReadResult) {
      this.grokAuthConfigured = grokAuthReadResult.status === 'ok'
    }
    const opencodeConfigChanged = this.advanceConfigHash(
      'lastOpencodeConfigHash',
      'opencodeFetchGeneration',
      opencodeSkipped,
      () => fetchers.hashOpenCodeGoConfig(openCodeGoConfig)
    )
    const miniMaxConfigChanged = this.advanceConfigHash(
      'lastMiniMaxConfigHash',
      'minimaxFetchGeneration',
      miniMaxDisabled,
      () => fetchers.hashMiniMaxConfig(miniMaxConfigResult)
    )
    const zcodeConfigChanged = this.advanceConfigHash(
      'lastZcodeConfigHash',
      'zcodeFetchGeneration',
      zcodeSkipped,
      () => fetchers.hashZcodePlanConfig(zcodePlanConfigResult)
    )
    const opencodeGeneration = this.opencodeFetchGeneration
    const miniMaxGeneration = this.minimaxFetchGeneration
    const zcodeGeneration = this.zcodeFetchGeneration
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
        opencodeMissingCredential:
          opencodeMissingCredential ||
          (this.providerUsageGate.isMissingCredentialSkip('opencode-go', this.usageViewers > 0) &&
            !(previousState.opencodeGo && hasUsageData(previousState.opencodeGo))),
        opencodeConfigChanged,
        kimiDisabled,
        miniMaxDisabled,
        miniMaxConfigChanged,
        grokDisabled,
        geminiDisabled,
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
    const claudeWatch = {
      gated: claudeFetchGated,
      runtime: claudeTarget.runtime,
      configDir: this.lastClaudeAuthSnapshot?.configDir,
      signal: providerSignals.claude
    }
    const codexWatch = {
      gated: codexFetchGated,
      runtime: codexTarget.runtime,
      homePath: codexHomePath,
      signal: providerSignals.codex
    }
    if (await this.credentialChangeWatcher.watchFullCycleHost(claudeWatch, codexWatch, signal)) {
      return null
    }
    const { resultsPromise, ...siblingResultPromises } = fetchers.startFullCycleProviderFetches({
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
      kimiDisabled,
      fetchKimi: (kimiSignal) => this.fetchKimiWithResolvedHome(kimiSignal),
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
    const results = await resultsPromise
    if (signal.aborted) {
      return null
    }
    applyOpenCodeGoApiKeyErrorFallback(results[2], opencodeSkipped, openCodeGoConfig)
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
      kimiDisabled,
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
      kimchiFetchGated,
      providerSignals,
      results,
      ...siblingResultPromises,
      kimchiResultPromise
    }
  }
}
