import { RateLimitServiceAntigravityAccounts } from './service-antigravity-accounts'
import { fetchGrokUsageWithCredentialWatch } from './service-grok-usage-fetch'
import type { FetchAllCyclePrepared } from './full-cycle-prepared'
import type { FullFetchOptions, GatedUsageProvider } from './service-types'
import * as claudeFresh from './service-claude-freshness'
import { buildFullCycleStartState, resolveZcodePlanCredential } from './full-cycle-start-state'
import * as gate from './provider-usage-gate'
import * as fetchers from './service-full-cycle-fetchers'
import { applyOpenCodeGoApiKeyErrorFallback } from './opencode-go-credential-fallback'
import { hasUsageData } from '../../../shared/agent-usage/display/usage-provider-windows'

export abstract class RateLimitServiceFullCyclePreparation extends RateLimitServiceAntigravityAccounts {
  protected fetchGrokWithCredentialWatch = (signal: AbortSignal) =>
    fetchGrokUsageWithCredentialWatch(
      signal,
      (s) => this.watchHostCredential('grok', 'host', null, s),
      (configured) => void (this.grokAuthConfigured = configured)
    )

  protected async prepareFetchAllCycle(
    signal: AbortSignal,
    options?: FullFetchOptions & { managedMistralVibe?: boolean }
  ): Promise<FetchAllCyclePrepared | null> {
    if (signal.aborted) {
      return null
    }
    const providerSignals = this.providerUsageGate.captureAllSignals()
    const force = options?.force === true
    const isBlocked = (p: GatedUsageProvider): boolean =>
      providerSignals[p].aborted || !this.isProviderUsageEnabled(p)
    const claudeDisabledAtStart = isBlocked('claude')
    const claudeFreshSkipped = claudeFresh.isFreshClaudeFullCycle(
      options,
      this.state.claude,
      this.lastClaudeCheckCompletedAt
    )
    const opencodeGen0 = this.opencodeFetchGeneration
    const miniMaxGen0 = this.minimaxFetchGeneration
    const zcodeGen0 = this.zcodeFetchGeneration
    const { claudeFetchTarget: claudeTarget, claudeFetchGeneration: claudeGeneration } = this
    const skipClaudePrep = claudeDisabledAtStart || claudeFreshSkipped
    const claudeAuthPreparation = skipClaudePrep
      ? undefined
      : await this.claudeAuthPreparationResolver?.(claudeTarget)
    if (signal.aborted) {
      return null
    }
    if (!skipClaudePrep && !isBlocked('claude')) {
      this.rememberClaudeAuthSnapshot(claudeAuthPreparation, claudeGeneration, claudeTarget)
    }
    const claudeProvenance = claudeAuthPreparation?.provenance ?? 'system'
    const { codexFetchTarget: codexTarget, codexFetchGeneration: codexGeneration } = this
    const codexDisabledBeforeProbe = isBlocked('codex')
    const codexHome = codexDisabledBeforeProbe
      ? { skip: true, homePath: null }
      : await this.resolveCodexHome(codexTarget)
    const codexGateAt = !codexDisabledBeforeProbe && codexHome.skip ? Date.now() : null
    if (signal.aborted) {
      return null
    }
    const shouldSkipProbe = (p: 'opencode-go' | 'zcode'): boolean =>
      providerSignals[p].aborted ||
      this.providerUsageGate.isConfiguredOnlyPreSkipped(
        p,
        this.providerUsageGate.getPolicy(p, this.usageViewers > 0),
        force
      )
    const opencodeBlockedBeforeProbe = shouldSkipProbe('opencode-go')
    const openCodeGoConfig = opencodeBlockedBeforeProbe
      ? fetchers.EMPTY_OPENCODE_GO_CONFIG
      : await this.resolveOpenCodeGoConfig()
    if (signal.aborted) {
      return null
    }
    const miniMaxConfigResult = isBlocked('minimax')
      ? fetchers.EMPTY_MINIMAX_CONFIG_RESULT
      : await this.resolveMiniMaxConfig()
    if (signal.aborted) {
      return null
    }
    const zcodeBlockedBeforeProbe = shouldSkipProbe('zcode')
    const zcodePlanConfigResult = zcodeBlockedBeforeProbe
      ? fetchers.EMPTY_ZCODE_PLAN_CONFIG_RESULT
      : await this.resolveZcodePlanConfig()
    if (signal.aborted) {
      return null
    }
    const claudeGenChanged = claudeGeneration !== this.claudeFetchGeneration
    if (
      claudeGenChanged ||
      codexGeneration !== this.codexFetchGeneration ||
      opencodeGen0 !== this.opencodeFetchGeneration ||
      miniMaxGen0 !== this.minimaxFetchGeneration ||
      zcodeGen0 !== this.zcodeFetchGeneration
    ) {
      this.fullFetchQueued = claudeFresh.requeueFullFetchOnGenerationChange(
        this.fullFetchQueued,
        options,
        this.claudeScope(),
        claudeGenChanged
      )
      return null
    }
    const settleProbe = (p: 'opencode-go' | 'zcode', skipped: boolean, hasCred: boolean): boolean =>
      !skipped &&
      !isBlocked(p) &&
      this.providerUsageGate.settleConfiguredOnlySkip(p, this.usageViewers > 0, hasCred)
    const opencodeMissingCredential = settleProbe(
      'opencode-go',
      opencodeBlockedBeforeProbe,
      gate.hasOpenCodeGoConfiguredCredential(openCodeGoConfig)
    )
    const zcodeMissingCredential = settleProbe(
      'zcode',
      zcodeBlockedBeforeProbe,
      gate.hasZcodeConfiguredCredential(zcodePlanConfigResult)
    )
    const claudeDisabled = claudeDisabledAtStart || isBlocked('claude')
    const codexDisabled = isBlocked('codex')
    const opencodeSkipped =
      opencodeBlockedBeforeProbe || opencodeMissingCredential || isBlocked('opencode-go')

    const grokDisabled = isBlocked('grok')

    const zcodeSkipped = zcodeBlockedBeforeProbe || zcodeMissingCredential || isBlocked('zcode')
    const siblingGates = {
      kimiDisabled: isBlocked('kimi'),
      miniMaxDisabled: isBlocked('minimax'),
      grokDisabled,
      geminiDisabled: isBlocked('gemini'),
      cursorDisabled: isBlocked('cursor'),
      zcodeSkipped,
      mistralVibeSkipped:
        options?.managedMistralVibe === true ||
        isBlocked('mistral-vibe') ||
        (!force && this.shouldSkipAutomatedFetch('mistral-vibe', this.state.mistralVibe))
    }
    const codexFetchGated = codexDisabled || codexHome.skip
    const codexHomePath = codexHome.homePath
    const codexProvenance = codexFetchGated
      ? null
      : this.getCodexProvenance(codexTarget, codexHomePath)
    const previousState = this.state
    const codexStateBeforeFetch =
      previousState.codex?.status === 'fetching' ? null : previousState.codex
    const opencodeConfigChanged = this.advanceConfigHash(
      'lastOpencodeConfigHash',
      'opencodeFetchGeneration',
      opencodeSkipped,
      () => fetchers.hashOpenCodeGoConfig(openCodeGoConfig)
    )
    const miniMaxConfigChanged = this.advanceConfigHash(
      'lastMiniMaxConfigHash',
      'minimaxFetchGeneration',
      siblingGates.miniMaxDisabled,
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
    // Live display does not waive automated Retry-After or 5-min freshness gates.
    const cp = claudeFresh.resolveFullCycleClaudePlan(
      options,
      { k: this.claudeTargetKey(claudeTarget), g: claudeGeneration },
      claudeDisabled,
      this.isClaudeOAuthUsageEnabled(),
      claudeFreshSkipped ||
        claudeGeneration !== this.claudeFetchGeneration ||
        (!force && this.shouldSkipAutomatedFetch('claude', previousState.claude))
    )
    const claudeFetchGated = cp.gated
    this.updateState(
      buildFullCycleStartState({
        previousState,
        ...siblingGates,
        claude: cp.keepStartState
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
        miniMaxConfigChanged,
        zcodeMissingCredential,
        zcodeConfigChanged,
        withFetchingStatus: (limits, provider) => this.withFetchingStatus(limits, provider)
      })
    )
    const missingWslCodexHome =
      codexFetchGated || codexHomePath ? null : this.getMissingWslCodexHomeResult(codexTarget)
    // A Retry-After hold can expire during preparation, so pace the read from here.
    if (
      !claudeFetchGated &&
      !force &&
      previousState.claude?.usageMetadata?.retryAtMs !== undefined
    ) {
      this.lastActiveFailureRetryAtByProvider.claude = Date.now()
    }
    const claudeWatch = {
      gated: claudeFetchGated,
      runtime: claudeTarget.runtime,
      configDir: this.claudeWatchConfigDir(claudeAuthPreparation),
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
      explicit: cp.explicit,
      requestedAt: cp.requestedAt,
      previousState,
      ...siblingGates,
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
      bindClaudeOutcome: () => this.bindClaudeOutcome(cp.explicit, claudeTarget, claudeGeneration),
      codexDisabled,
      codexFetchGated,
      codexHomePath,
      codexReadingAccount: codexHome.readingAccount,
      missingWslCodexHome,
      opencodeSkipped,
      openCodeGoApiKey: openCodeGoConfig.apiKey,
      openCodeGoCookie: openCodeGoConfig.sessionCookie,
      openCodeGoWorkspaceIdOverride: openCodeGoConfig.workspaceIdOverride,
      onOpenCodeGoApiKeyResolved: (r) => {
        if (
          opencodeGeneration === this.opencodeFetchGeneration &&
          !providerSignals['opencode-go'].aborted
        ) {
          // An undecryptable or briefly unreadable saved key still counts, so the bar stays up.
          this.openCodeGoApiKeyConfigured =
            r.status === 'found' ||
            openCodeGoConfig.apiKeyError !== null ||
            openCodeGoConfig.apiKeyReadSkipped
        }
      },
      fetchKimi: (kimiSignal) => this.fetchKimiWithResolvedHome(kimiSignal),
      miniMaxConfigResult,
      fetchGrok: (grokSignal) => this.fetchGrokWithCredentialWatch(grokSignal),
      geminiCliOAuthEnabled: this.geminiCliOAuthEnabledResolver?.() ?? false,
      onCursorAuthConfigured: (configured) => void (this.cursorAuthConfigured = configured),
      zcodePlanConfigResult,
      zcodePlanCredential
    })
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
      ...siblingGates,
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
      zcodeConfigChanged,
      zcodeGeneration,
      claudeFetchGated,
      providerSignals,
      results,
      ...siblingResultPromises
    }
  }
}
