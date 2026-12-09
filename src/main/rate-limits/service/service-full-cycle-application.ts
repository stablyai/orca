import { RateLimitServiceFullCyclePreparation } from './service-full-cycle-preparation'
import { isZcodeUsageCredentialCurrent } from '../providers/zcode/zcode-usage-credentials'
import { settleSiblingProviderResult } from './service-sibling-provider-result'
import { hasKnownProvenanceChange } from './service-result-policy'
import { resolveMuseCycleState, startMuseUsageFetch } from './service-muse-usage-fetch'
import { resolveDeepSeekCycleState, startDeepSeekUsageFetch } from './service-deepseek-usage-fetch'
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
    const deepseekBeforeFetch = this.state.deepseek
    const deepseekProviderSignal = this.providerUsageAbortSignal('deepseek')
    const deepseekCycle = new AbortController()
    const deepseekTask = startDeepSeekUsageFetch({
      signal: AbortSignal.any([signal, deepseekProviderSignal, deepseekCycle.signal]),
      enabled: this.isProviderUsageEnabled('deepseek'),
      rateLimitedUntilMs: !options?.force
        ? deepseekBeforeFetch?.usageMetadata?.retryAtMs
        : undefined,
      previous: deepseekBeforeFetch,
      resolveConfig: () => this.resolveDeepSeekConfig(),
      getGeneration: () => this.deepseekFetchGeneration,
      getLastConfigHash: () => this.lastDeepSeekConfigHash,
      onConfigChanged: (nextHash) => {
        this.lastDeepSeekConfigHash = nextHash
        this.deepseekFetchGeneration += 1
      },
      withFetchingStatus: (prev) => this.withFetchingStatus(prev, 'deepseek'),
      onBeforeFetch: (deepseek) => this.updateState({ ...this.state, deepseek }),
      getCurrent: () => this.state.deepseek
    })
    const copilotTask = startCopilotUsageFetch(this.copilotUsageHost(), signal)
    let prepared
    try {
      prepared = await this.prepareFetchAllCycle(signal, options)
    } finally {
      if (!prepared) {
        museCycle.abort()
        deepseekCycle.abort()
        copilotTask.abort()
        await Promise.all([museResultPromise, deepseekTask.promise, copilotTask.promise])
        deepseekTask.restoreIfAborted()
      }
    }
    if (!prepared) {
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
      ollamaGeneration,
      zcodeSkipped,
      claudeFetchGated,
      providerSignals,
      results: [claudeResult, codexResult, opencodeGoResult, kimiResult, miniMaxResult],
      grokResultPromise,
      geminiResultPromise,
      cursorResultPromise,
      zcodeResultPromise,
      ollamaResultPromise
    } = prepared
    if (signal.aborted) {
      deepseekTask.restoreIfAborted()
      return
    }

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
      deepseekTask.restoreIfAborted()
      return
    }
    const latestClaudeAuthPreparation =
      !claudeFetchGated && isCurrent('claude') && claudeGeneration === this.claudeFetchGeneration
        ? await this.claudeAuthPreparationResolver?.(claudeTarget)
        : undefined
    if (signal.aborted) {
      deepseekTask.restoreIfAborted()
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
      !claudeFetchGated &&
      isCurrent('claude') &&
      claudeGeneration === this.claudeFetchGeneration &&
      claudeProvenance === latestClaudeProvenance &&
      this.isSameClaudeTarget(claudeTarget, this.claudeFetchTarget)
    const shouldApplyOpencode =
      !opencodeSkipped &&
      isCurrent('opencode-go') &&
      opencodeGeneration === this.opencodeFetchGeneration
    const shouldApplyMiniMax =
      !miniMaxDisabled && isCurrent('minimax') && miniMaxGeneration === this.minimaxFetchGeneration

    if (shouldApplyClaude) {
      this.trackActiveFailureStreak('claude', claude)
      const home = prepared.claudeAuthPreparation?.configDir
      this.rememberUsageReadingAccount('claude', claudeTarget, home, claudeProvenance)
    }
    if (shouldApplyCodex) {
      this.trackActiveFailureStreak('codex', codex)
      const home = prepared.codexHomePath
      this.rememberUsageReadingAccount('codex', codexTarget, home, codexProvenance)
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
        ? opencodeConfigChanged
          ? opencodeGo
          : this.applyStalePolicy(opencodeGo, previousState.opencodeGo)
        : this.state.opencodeGo,
      kimi: this.applyStalePolicy(kimi, previousState.kimi),
      minimax: shouldApplyMiniMax
        ? miniMaxConfigChanged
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
    const [grokSettled, geminiSettled, cursorSettled, zcodeSettled, ollamaSettled] =
      await Promise.all([
        grokResultPromise,
        geminiResultPromise,
        cursorResultPromise,
        zcodeResultPromise,
        ollamaResultPromise
      ])
    if (signal.aborted) {
      deepseekTask.restoreIfAborted()
      return
    }
    const shouldApplyGrok = !grokDisabled && isCurrent('grok')
    const shouldApplyGemini = !geminiDisabled && isCurrent('gemini')
    const shouldApplyCursor = !cursorDisabled && isCurrent('cursor')
    const shouldApplyZcode =
      !zcodeSkipped && isCurrent('zcode') && zcodeGeneration === this.zcodeFetchGeneration
    const grok = settleSiblingProviderResult('grok', grokSettled)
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
    const zcodeAccount = zcode.usageMetadata?.authProvenance
    const sameZcodeAccount =
      previousZcodeAccount !== undefined &&
      zcodeAccount !== undefined &&
      previousZcodeAccount === zcodeAccount
    if (shouldApplyGrok) {
      this.trackActiveFailureStreak('grok', grok)
    }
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
      grok: shouldApplyGrok ? this.applyStalePolicy(grok, previousState.grok) : this.state.grok,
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
        : zcodeConfigChanged
          ? zcode
          : zcode.status === 'error' && !sameZcodeAccount
            ? zcode
            : this.applyStalePolicy(zcode, previousState.zcode)
    })

    // Published separately so slow CLI probes never delay the sibling batch above.
    const [museSettled, deepseekFetch, copilotSettled] = await Promise.all([
      museResultPromise,
      deepseekTask.promise,
      copilotTask.promise
    ])
    if (signal.aborted) {
      deepseekTask.restoreIfAborted()
      return
    }
    const muse = resolveMuseCycleState({
      museEnabledAtStart: museEnabled,
      museEnabledNow: this.isProviderUsageEnabled('muse'),
      aborted: museProviderSignal.aborted,
      settled: museSettled,
      beforeFetch: museBeforeFetch,
      current: this.state.muse,
      hasDisabledMuseOverride: this.providerUsageGate.hasDisabledMuseOverride(),
      applyStalePolicy: (fresh, prev) => this.applyStalePolicy(fresh, prev),
      onSettled: (reading) => this.trackActiveFailureStreak('muse', reading)
    })
    const deepseek = resolveDeepSeekCycleState({
      enabledNow: this.isProviderUsageEnabled('deepseek'),
      aborted: deepseekProviderSignal.aborted,
      currentGeneration: this.deepseekFetchGeneration,
      fetchGeneration: deepseekFetch.generation,
      configChanged: deepseekFetch.configChanged,
      skipped: deepseekFetch.skipped,
      settled: deepseekFetch.settled,
      beforeFetch: deepseekBeforeFetch,
      current: this.state.deepseek,
      applyStalePolicy: (fresh, prev) => this.applyStalePolicy(fresh, prev),
      onSettled: (reading) => this.trackActiveFailureStreak('deepseek', reading)
    })
    const copilot = copilotTask.resolve(copilotSettled)
    const ollama = settleSiblingProviderResult('ollama', await ollamaSettled)
    this.updateState({
      ...this.state,
      muse,
      deepseek,
      copilot,
      ollama:
        ollamaGeneration === this.ollamaFetchGeneration
          ? this.applyStalePolicy(ollama, previousState.ollama)
          : this.state.ollama
    })
  }
}
