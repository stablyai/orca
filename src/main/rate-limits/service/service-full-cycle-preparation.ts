import { hasUsageData } from '../../../shared/agent-usage/display/usage-provider-windows'
import type { ClaudeUsageProxySettings } from '../providers/claude/claude-settings-proxy'
import type { ActiveReadings } from './active-readings'
import {
  allowsClaudePtyFallback,
  allowsClaudeUsagePanelSupplement,
  type ClaudeUsageAccount
} from './claude-usage-account'
import {
  codexUsageProvenance,
  keepStoppedCodexReading,
  missingWslCodexHomeReading,
  type CodexUsageAccount
} from './codex-usage-account'
import type { CredentialChangeWatcher } from './credential-change-fingerprint'
import type { ExternalUsageService } from './external-usage-service'
import { shouldSkipAutomatedFetch, type FailureBackoff } from './failure-backoff'
import type { FetchAllCyclePrepared } from './full-cycle-prepared'
import { buildFullCycleStartState, resolveZcodePlanCredential } from './full-cycle-start-state'
import { applyOpenCodeGoApiKeyErrorFallback } from './opencode-go-credential-fallback'
import * as usageGate from './provider-usage-gate'
import * as claudeFresh from './service-claude-freshness'
import * as fetchers from './service-full-cycle-fetchers'
import type { MuseUsageAccount } from './service-muse-usage-fetch'
import { withFetchingStatus } from './service-result-policy'
import type {
  FullFetchOptions,
  GatedUsageProvider,
  GeminiCliOAuthEnabledResolver
} from './service-types'
import type { SiblingProviders } from './sibling-providers/sibling-providers'

export type FullCycleDeps = {
  gate: usageGate.ProviderUsageGate
  readings: ActiveReadings
  backoff: FailureBackoff
  credentialWatcher: CredentialChangeWatcher
  externalUsage?: ExternalUsageService
  claude: ClaudeUsageAccount
  codex: CodexUsageAccount
  muse: MuseUsageAccount
  siblings: SiblingProviders
  networkProxySettings: () => ClaudeUsageProxySettings | undefined
  /** An account or saved key changed while preparing; the full read has to start over. */
  requeueFull: (options: FullFetchOptions | undefined, claudeGenerationChanged: boolean) => void
}

/** Settles who may be read in one full cycle, then starts those reads. */
export class FullCyclePreparation {
  geminiCliOAuthEnabledResolver: GeminiCliOAuthEnabledResolver | null = null

  constructor(private readonly deps: FullCycleDeps) {}

  async prepare(
    signal: AbortSignal,
    options?: FullFetchOptions
  ): Promise<FetchAllCyclePrepared | null> {
    const { gate, readings, siblings, codex, requeueFull, backoff, credentialWatcher } = this.deps
    if (signal.aborted) {
      return null
    }
    const providerSignals = gate.captureAllSignals()
    const force = options?.force === true
    const isBlocked = (p: GatedUsageProvider): boolean =>
      providerSignals[p].aborted || !gate.isEnabled(p)
    const claudeDisabledAtStart = isBlocked('claude')
    const claudeFreshSkipped = claudeFresh.isFreshClaudeFullCycle(
      options,
      readings.current.claude,
      this.deps.claude.lastCheckedAt
    )
    const opencodeGen0 = siblings.openCodeGo.generation.current
    const miniMaxGen0 = siblings.miniMax.generation.current
    const zcodeGen0 = siblings.zcode.generation.current
    const claudeTarget = this.deps.claude.target
    const claudeGeneration = this.deps.claude.generation
    const skipClaudePrep = claudeDisabledAtStart || claudeFreshSkipped
    const claudeAuthPreparation = skipClaudePrep
      ? undefined
      : await this.deps.claude.authResolver?.(claudeTarget)
    if (signal.aborted) {
      return null
    }
    if (!skipClaudePrep && !isBlocked('claude')) {
      this.deps.claude.rememberLogin(claudeAuthPreparation, claudeGeneration, claudeTarget)
    }
    const claudeProvenance = claudeAuthPreparation?.provenance ?? 'system'
    const { target: codexTarget, generation: codexGeneration } = codex
    const codexDisabledBeforeProbe = isBlocked('codex')
    const codexHome = codexDisabledBeforeProbe
      ? { skip: true, homePath: null, stoppedReason: undefined }
      : await codex.resolveHome(codexTarget)
    const codexGateAt = !codexDisabledBeforeProbe && codexHome.skip ? Date.now() : null
    if (signal.aborted) {
      return null
    }
    if (codexGeneration === codex.generation && !isBlocked('codex')) {
      keepStoppedCodexReading(this.deps.readings, codexHome.stoppedReason)
    }
    const shouldSkipProbe = (p: 'opencode-go' | 'zcode'): boolean =>
      providerSignals[p].aborted || gate.isConfiguredOnlyPreSkipped(p, gate.getPolicy(p), force)
    const opencodeBlockedBeforeProbe = shouldSkipProbe('opencode-go')
    const openCodeGoConfig = opencodeBlockedBeforeProbe
      ? fetchers.EMPTY_OPENCODE_GO_CONFIG
      : await siblings.openCodeGo.resolveConfig()
    if (signal.aborted) {
      return null
    }
    const miniMaxConfigResult = isBlocked('minimax')
      ? fetchers.EMPTY_MINIMAX_CONFIG_RESULT
      : await siblings.miniMax.resolveConfig()
    if (signal.aborted) {
      return null
    }
    const zcodeBlockedBeforeProbe = shouldSkipProbe('zcode')
    const zcodePlanConfigResult = zcodeBlockedBeforeProbe
      ? fetchers.EMPTY_ZCODE_PLAN_CONFIG_RESULT
      : await siblings.zcode.resolveConfig()
    if (signal.aborted) {
      return null
    }
    const claudeGenChanged = claudeGeneration !== this.deps.claude.generation
    if (
      claudeGenChanged ||
      codexGeneration !== codex.generation ||
      opencodeGen0 !== siblings.openCodeGo.generation.current ||
      miniMaxGen0 !== siblings.miniMax.generation.current ||
      zcodeGen0 !== siblings.zcode.generation.current
    ) {
      requeueFull(options, claudeGenChanged)
      return null
    }
    const settleProbe = (p: 'opencode-go' | 'zcode', skipped: boolean, hasCred: boolean): boolean =>
      !skipped && !isBlocked(p) && gate.settleConfiguredOnlySkip(p, hasCred)
    const opencodeMissingCredential = settleProbe(
      'opencode-go',
      opencodeBlockedBeforeProbe,
      usageGate.hasOpenCodeGoConfiguredCredential(openCodeGoConfig)
    )
    const zcodeMissingCredential = settleProbe(
      'zcode',
      zcodeBlockedBeforeProbe,
      usageGate.hasZcodeConfiguredCredential(zcodePlanConfigResult)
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
      cursorDisabled:
        isBlocked('cursor') ||
        (!force && shouldSkipAutomatedFetch('cursor', readings.current.cursor)),
      zcodeSkipped,
      mistralVibeSkipped:
        isBlocked('mistral-vibe') ||
        (!force && shouldSkipAutomatedFetch('mistral-vibe', readings.current.mistralVibe))
    }
    const codexFetchGated = codexDisabled || codexHome.skip
    const codexHomePath = codexHome.homePath
    const codexProvenance = codexFetchGated
      ? null
      : codexUsageProvenance(codexTarget, codexHomePath)
    const previousState = readings.current
    const codexStateBeforeFetch =
      previousState.codex?.status === 'fetching' ? null : previousState.codex
    const opencodeConfigChanged =
      !opencodeSkipped &&
      siblings.openCodeGo.generation.advance(fetchers.hashOpenCodeGoConfig(openCodeGoConfig))
    const miniMaxConfigChanged =
      !siblingGates.miniMaxDisabled &&
      siblings.miniMax.generation.advance(fetchers.hashMiniMaxConfig(miniMaxConfigResult))
    const zcodeConfigChanged =
      !zcodeSkipped &&
      siblings.zcode.generation.advance(fetchers.hashZcodePlanConfig(zcodePlanConfigResult))
    const opencodeGeneration = siblings.openCodeGo.generation.current
    const miniMaxGeneration = siblings.miniMax.generation.current
    const zcodeGeneration = siblings.zcode.generation.current
    const zcodePlanCredential = resolveZcodePlanCredential(zcodePlanConfigResult)
    // Live display does not waive automated Retry-After or 5-min freshness gates.
    const cp = claudeFresh.resolveFullCycleClaudePlan(
      options,
      { k: this.deps.claude.targetKey(claudeTarget), g: claudeGeneration },
      claudeDisabled,
      this.deps.claude.isActivePollingEnabled(
        claudeAuthPreparation?.readingAccount?.accountId ?? null
      ),
      claudeFreshSkipped ||
        claudeGeneration !== this.deps.claude.generation ||
        (!force && shouldSkipAutomatedFetch('claude', previousState.claude))
    )
    const claudeFetchGated = cp.gated
    readings.update(
      buildFullCycleStartState({
        previousState,
        ...siblingGates,
        claude: cp.keepStartState
          ? previousState.claude
          : this.deps.claude.stateAtCycleStart(previousState.claude),
        codexDisabled,
        codexFetchGated,
        codexStateBeforeFetch,
        opencodeSkipped,
        opencodeMissingCredential:
          opencodeMissingCredential ||
          (gate.isMissingCredentialSkip('opencode-go') &&
            !(previousState.opencodeGo && hasUsageData(previousState.opencodeGo))),
        opencodeConfigChanged,
        miniMaxConfigChanged,
        zcodeMissingCredential,
        zcodeConfigChanged,
        withFetchingStatus: (limits, provider) => withFetchingStatus(limits, provider)
      })
    )
    const missingWslCodexHome =
      codexFetchGated || codexHomePath ? null : missingWslCodexHomeReading(codexTarget)
    // A Retry-After hold can expire during preparation, so pace the read from here.
    if (
      !claudeFetchGated &&
      !force &&
      previousState.claude?.usageMetadata?.retryAtMs !== undefined
    ) {
      backoff.lastRetryAt.claude = Date.now()
    }
    const claudeWatch = {
      gated: claudeFetchGated,
      runtime: claudeTarget.runtime,
      configDir: this.deps.claude.watchedConfigDir(claudeAuthPreparation),
      signal: providerSignals.claude
    }
    const codexWatch = {
      gated: codexFetchGated,
      runtime: codexTarget.runtime,
      homePath: codexHomePath,
      signal: providerSignals.codex
    }
    if (await credentialWatcher.watchFullCycleHost(claudeWatch, codexWatch, signal)) {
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
      claudeFetchSignal: AbortSignal.any([signal, this.deps.claude.signal, providerSignals.claude]),
      networkProxySettings: this.deps.networkProxySettings(),
      claudeDisabled,
      claudeFetchGated,
      claudeAuthPreparation,
      allowClaudePtyFallback: allowsClaudePtyFallback(claudeAuthPreparation),
      ...this.deps.externalUsage?.cycleOverrides({
        claudeAuth: claudeAuthPreparation,
        claudeTarget,
        claudeLiveUsage: () => this.deps.claude.liveUsage,
        codexHome,
        codexTarget,
        codexProvenance,
        missingWslCodexHome,
        networkProxySettings: this.deps.networkProxySettings,
        force
      }),
      allowClaudeUsagePanelSupplement: allowsClaudeUsagePanelSupplement(),
      bindClaudeOutcome: () =>
        this.deps.claude.bindOutcome(cp.explicit, claudeTarget, claudeGeneration),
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
          opencodeGeneration === siblings.openCodeGo.generation.current &&
          !providerSignals['opencode-go'].aborted
        ) {
          siblings.openCodeGo.noteApiKeyResolution(r, openCodeGoConfig)
        }
      },
      fetchKimi: (kimiSignal) => siblings.kimi.fetch(kimiSignal),
      miniMaxConfigResult,
      fetchGrok: (grokSignal) => siblings.grok.fetch(grokSignal),
      geminiCliOAuthEnabled: this.geminiCliOAuthEnabledResolver?.() ?? false,
      onCursorAuthConfigured: (configured) => void (siblings.cursor.authConfigured = configured),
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
