import { RateLimitServiceAntigravityAccounts } from './service-antigravity-accounts'
import { readGrokAuthSession } from '../providers/grok/grok-auth'
import type { FetchAllCyclePrepared } from './full-cycle-prepared'
import type { GatedUsageProvider } from './service-types'
import { buildFullCycleStartState, resolveZcodePlanCredential } from './full-cycle-start-state'
import {
  hasOpenCodeGoConfiguredCredential,
  hasZcodeConfiguredCredential
} from './provider-usage-gate'
import * as fetchers from './service-full-cycle-fetchers'
import { applyOpenCodeGoApiKeyErrorFallback } from './opencode-go-credential-fallback'
import { hasUsageData } from '../../../shared/agent-usage/display/usage-provider-windows'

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
    const opencodeGen0 = this.opencodeFetchGeneration
    const miniMaxGen0 = this.minimaxFetchGeneration
    const zcodeGen0 = this.zcodeFetchGeneration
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
    const codexDisabledBeforeProbe = isBlocked('codex')
    const codexHome = codexDisabledBeforeProbe
      ? { skip: true, homePath: null }
      : await this.resolveCodexHome(codexTarget)
    const codexGateAt = !codexDisabledBeforeProbe && codexHome.skip ? Date.now() : null
    if (signal.aborted) {
      return null
    }
    const shouldSkipProbe = (provider: 'opencode-go' | 'zcode'): boolean =>
      providerSignals[provider].aborted ||
      this.providerUsageGate.isConfiguredOnlyPreSkipped(
        provider,
        this.providerUsageGate.getPolicy(provider, this.usageViewers > 0),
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
    const generationChanged =
      claudeGeneration !== this.claudeFetchGeneration ||
      codexGeneration !== this.codexFetchGeneration ||
      opencodeGen0 !== this.opencodeFetchGeneration ||
      miniMaxGen0 !== this.minimaxFetchGeneration ||
      zcodeGen0 !== this.zcodeFetchGeneration
    if (generationChanged) {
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
    const heldClaude =
      !force && !claudeDisabled && this.heldClaudeUsage(previousState.claude, claudeAuthPreparation)
    this.updateState(
      buildFullCycleStartState({
        previousState,
        claude: claudeDisabled
          ? previousState.claude
          : heldClaude || this.claudeStateAtCycleStart(previousState.claude),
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
      !!heldClaude
    // A Retry-After hold can expire during preparation, so pace the read from here.
    const retryAt = previousState.claude?.usageMetadata?.retryAtMs
    if (!claudeFetchGated && !force && retryAt !== undefined) {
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
      providerSignals,
      results,
      ...siblingResultPromises
    }
  }
}
