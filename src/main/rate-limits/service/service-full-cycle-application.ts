import { RateLimitServiceFullCyclePreparation } from './service-full-cycle-preparation'
import { isZcodeUsageCredentialCurrent } from '../providers/zcode/zcode-usage-credentials'
import { settleSiblingProviderResult } from './service-sibling-provider-result'
import { hasKnownProvenanceChange } from './service-result-policy'
import { resolveMuseCycleState, startMuseUsageFetch } from './service-muse-usage-fetch'
import { startPrepaidParallelUsageFetches } from './service-prepaid-parallel-fetch'
import { startCopilotUsageFetch } from './service-copilot-usage-fetch'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { GatedUsageProvider } from './service-types'

export abstract class RateLimitServiceFullCycleApplication extends RateLimitServiceFullCyclePreparation {
  protected async runFetchAllCycle(
    signal: AbortSignal,
    options?: { force?: boolean }
  ): Promise<void> {
    const museBeforeFetch = this.state.muse
    const museEnabled = this.isProviderUsageEnabled('muse')
    const museProviderSignal = this.providerUsageAbortSignal('muse')
    const museCycle = new AbortController()
    const museResultPromise = startMuseUsageFetch({
      signal: AbortSignal.any([signal, museProviderSignal, museCycle.signal]),
      enabled: museEnabled,
      previous: museBeforeFetch,
      hasDisabledMuseOverride: this.providerUsageGate.hasDisabledMuseOverride(),
      withFetchingStatus: (prev) => this.withFetchingStatus(prev, 'muse'),
      onBeforeFetch: (muse) => this.updateState({ ...this.state, muse })
    })
    const prepaidTask = startPrepaidParallelUsageFetches(
      {
        isProviderUsageEnabled: (p) => this.isProviderUsageEnabled(p),
        providerUsageAbortSignal: (p) => this.providerUsageAbortSignal(p),
        getDeepSeek: () => this.state.deepseek,
        setDeepSeek: (deepseek) => this.updateState({ ...this.state, deepseek }),
        resolveDeepSeekConfig: () => this.resolveDeepSeekConfig(),
        getDeepSeekGeneration: () => this.deepseekFetchGeneration,
        getLastDeepSeekConfigHash: () => this.lastDeepSeekConfigHash,
        onDeepSeekConfigChanged: (nextHash) => {
          this.lastDeepSeekConfigHash = nextHash
          this.deepseekFetchGeneration += 1
        },
        getOpenRouter: () => this.state.openrouter,
        setOpenRouter: (openrouter) => this.updateState({ ...this.state, openrouter }),
        resolveOpenRouterConfig: () => this.resolveOpenRouterConfig(),
        getOpenRouterGeneration: () => this.openrouterFetchGeneration,
        getLastOpenRouterConfigHash: () => this.lastOpenRouterConfigHash,
        onOpenRouterConfigChanged: (nextHash) => {
          this.lastOpenRouterConfigHash = nextHash
          this.openrouterFetchGeneration += 1
        },
        withFetchingStatus: (prev, provider) => this.withFetchingStatus(prev, provider),
        applyStalePolicy: (fresh, prev) => this.applyStalePolicy(fresh, prev),
        trackActiveFailureStreak: (provider, reading) =>
          this.trackActiveFailureStreak(provider, reading)
      },
      signal,
      options
    )
    const copilotTask = startCopilotUsageFetch(this.copilotUsageHost(), signal)
    let prepaidSettledPublished = false
    try {
      const prepared = await this.prepareFetchAllCycle(signal, options)
      if (!prepared || signal.aborted) {
        return
      }
      const {
        claudeTarget,
        claudeGeneration,
        claudeProvenance,
        codexTarget,
        previousState,
        codexFetchGated,
        codexGateAt,
        codexStateBeforeFetch,
        codexProvenance,
        codexGeneration,
        providerSignals,
        results: [claudeResult, codexResult, opencodeGoResult, kimiResult, miniMaxResult]
      } = prepared

      const claude = settleSiblingProviderResult('claude', claudeResult)
      const codex = settleSiblingProviderResult('codex', codexResult)
      const opencodeGoSettled = settleSiblingProviderResult('opencode-go', opencodeGoResult)
      const opencodeGo: ProviderRateLimits =
        opencodeGoResult.status === 'fulfilled'
          ? opencodeGoSettled
          : { ...opencodeGoSettled, monthly: null }
      const kimi = settleSiblingProviderResult('kimi', kimiResult)
      const miniMax = settleSiblingProviderResult('minimax', miniMaxResult)

      const isCurrent = (provider: GatedUsageProvider): boolean =>
        !providerSignals[provider].aborted && this.isProviderUsageEnabled(provider)
      const latestCodexHome =
        !codexFetchGated && isCurrent('codex') && codexGeneration === this.codexFetchGeneration
          ? await this.resolveCodexHome(codexTarget)
          : null
      const gateAt = latestCodexHome?.skip ? Date.now() : codexGateAt
      if (signal.aborted) {
        return
      }
      const latestClaudeAuthPreparation =
        !prepared.claudeFetchGated &&
        isCurrent('claude') &&
        claudeGeneration === this.claudeFetchGeneration
          ? await this.claudeAuthPreparationResolver?.(claudeTarget)
          : undefined
      if (signal.aborted) {
        return
      }
      const latestClaudeProvenance = latestClaudeAuthPreparation?.provenance ?? 'system'
      // Skips have no provenance and must not reattribute in-flight usage to System Default (#STA-4422).
      const shouldApplyCodex =
        latestCodexHome !== null &&
        isCurrent('codex') &&
        !latestCodexHome.skip &&
        codexGeneration === this.codexFetchGeneration &&
        codexProvenance === this.getCodexProvenance(codexTarget, latestCodexHome.homePath)
      const codexBecameUnavailable =
        latestCodexHome?.skip && isCurrent('codex') && codexGeneration === this.codexFetchGeneration
      // Gated Claude made no attempt; passthrough must not advance failure or stale-policy clocks.
      const shouldApplyClaude =
        !prepared.claudeFetchGated &&
        isCurrent('claude') &&
        claudeGeneration === this.claudeFetchGeneration &&
        claudeProvenance === latestClaudeProvenance &&
        this.isSameClaudeTarget(claudeTarget, this.claudeFetchTarget)
      const shouldApplyOpencode =
        !prepared.opencodeSkipped &&
        isCurrent('opencode-go') &&
        prepared.opencodeGeneration === this.opencodeFetchGeneration
      const shouldApplyMiniMax =
        !prepared.miniMaxDisabled &&
        isCurrent('minimax') &&
        prepared.miniMaxGeneration === this.minimaxFetchGeneration

      if (shouldApplyClaude) {
        this.trackActiveFailureStreak('claude', claude)
        this.rememberUsageReadingAccount(
          'claude',
          claudeTarget,
          prepared.claudeAuthPreparation?.configDir,
          claudeProvenance
        )
      }
      if (shouldApplyCodex) {
        this.trackActiveFailureStreak('codex', codex)
        this.rememberUsageReadingAccount(
          'codex',
          codexTarget,
          prepared.codexHomePath,
          codexProvenance
        )
      }
      if (shouldApplyOpencode) {
        this.trackActiveFailureStreak('opencode-go', opencodeGo)
      }
      this.trackActiveFailureStreak('kimi', kimi)
      if (shouldApplyMiniMax) {
        this.trackActiveFailureStreak('minimax', miniMax)
      }

      // Both generation and provenance must match before an in-flight Codex result can publish.
      this.updateState({
        ...this.state,
        claude: shouldApplyClaude
          ? this.resolveClaudeFetchApply(claude, previousState.claude)
          : this.state.claude,
        codex: shouldApplyCodex
          ? this.applyStalePolicy(codex, previousState.codex)
          : codexBecameUnavailable
            ? codexStateBeforeFetch
            : this.state.codex,
        opencodeGo: shouldApplyOpencode
          ? prepared.opencodeConfigChanged
            ? opencodeGo
            : this.applyStalePolicy(opencodeGo, previousState.opencodeGo)
          : this.state.opencodeGo,
        kimi: this.applyStalePolicy(kimi, previousState.kimi),
        minimax: shouldApplyMiniMax
          ? prepared.miniMaxConfigChanged
            ? miniMax
            : this.applyStalePolicy(miniMax, previousState.minimax)
          : this.state.minimax
      })

      this.lastCodexFullGate =
        gateAt !== null && isCurrent('codex') && codexGeneration === this.codexFetchGeneration
          ? {
              at: gateAt,
              generation: codexGeneration,
              target: codexTarget,
              reading: this.state.codex
            }
          : null

      const [geminiSettled, cursorSettled, zcodeSettled] = await Promise.all([
        prepared.geminiResultPromise,
        prepared.cursorResultPromise,
        prepared.zcodeResultPromise
      ])
      if (signal.aborted) {
        return
      }
      const shouldApplyGemini = !prepared.geminiDisabled && isCurrent('gemini')
      const shouldApplyCursor = !prepared.cursorDisabled && isCurrent('cursor')
      const shouldApplyZcode =
        !prepared.zcodeSkipped &&
        isCurrent('zcode') &&
        prepared.zcodeGeneration === this.zcodeFetchGeneration
      const gemini = settleSiblingProviderResult('gemini', geminiSettled)
      const cursor = settleSiblingProviderResult('cursor', cursorSettled)
      const settledZcode = settleSiblingProviderResult('zcode', zcodeSettled)
      const zcode =
        shouldApplyZcode && !isZcodeUsageCredentialCurrent(settledZcode)
          ? {
              ...settledZcode,
              status: 'unavailable' as const,
              session: null,
              weekly: null,
              monthly: null,
              error: 'ZCode Coding Plan account changed during refresh'
            }
          : settledZcode
      // Discard Cursor stale usage only for a known account change; unidentified transient failures retain their last reading.
      const cursorAccountChanged = hasKnownProvenanceChange(previousState.cursor, cursor)
      const previousZcodeAccount = previousState.zcode?.usageMetadata?.authProvenance
      const sameZcodeAccount =
        previousZcodeAccount !== undefined &&
        previousZcodeAccount === zcode.usageMetadata?.authProvenance
      if (shouldApplyGemini) {
        this.trackActiveFailureStreak('gemini', gemini)
      }
      if (shouldApplyCursor) {
        this.trackActiveFailureStreak('cursor', cursor)
      }
      if (shouldApplyZcode) {
        this.trackActiveFailureStreak('zcode', zcode)
      }
      this.updateState({
        ...this.state,
        gemini: shouldApplyGemini
          ? this.applyStalePolicy(gemini, previousState.gemini)
          : this.state.gemini,
        cursor: shouldApplyCursor
          ? cursorAccountChanged
            ? cursor
            : this.applyStalePolicy(cursor, previousState.cursor)
          : this.state.cursor,
        zcode: !shouldApplyZcode
          ? this.state.zcode
          : prepared.zcodeConfigChanged
            ? zcode
            : zcode.status === 'error' && !sameZcodeAccount
              ? zcode
              : this.applyStalePolicy(zcode, previousState.zcode)
      })

      // Published separately so slow CLI probes never delay the sibling batch above.
      const [grokSettled, museSettled, prepaidSettled, copilotSettled] = await Promise.all([
        prepared.grokResultPromise,
        museResultPromise,
        prepaidTask.promise,
        copilotTask.promise
      ])
      if (signal.aborted) {
        return
      }
      const shouldApplyGrok = !prepared.grokDisabled && isCurrent('grok')
      const grok = settleSiblingProviderResult('grok', grokSettled)
      if (shouldApplyGrok) {
        this.trackActiveFailureStreak('grok', grok)
      }
      const applyStalePolicy = this.applyStalePolicy.bind(this)
      const muse = resolveMuseCycleState({
        museEnabledAtStart: museEnabled,
        museEnabledNow: this.isProviderUsageEnabled('muse'),
        aborted: museProviderSignal.aborted,
        settled: museSettled,
        beforeFetch: museBeforeFetch,
        current: this.state.muse,
        hasDisabledMuseOverride: this.providerUsageGate.hasDisabledMuseOverride(),
        applyStalePolicy,
        onSettled: (reading) => this.trackActiveFailureStreak('muse', reading)
      })
      const { deepseek, openrouter } = prepaidTask.resolve(prepaidSettled)
      const copilot = copilotTask.resolve(copilotSettled)
      const nextGrok = shouldApplyGrok
        ? applyStalePolicy(grok, previousState.grok)
        : this.state.grok
      prepaidSettledPublished = true
      this.updateState({ ...this.state, grok: nextGrok, muse, deepseek, openrouter, copilot })
    } finally {
      if (!prepaidSettledPublished) {
        museCycle.abort()
        prepaidTask.abort()
        copilotTask.abort()
        await Promise.all([museResultPromise, prepaidTask.promise, copilotTask.promise])
        prepaidTask.restoreIfAborted()
      }
    }
  }
}
