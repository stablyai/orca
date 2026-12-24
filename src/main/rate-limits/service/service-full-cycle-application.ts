import { RateLimitServiceFullCyclePreparation } from './service-full-cycle-preparation'
import { isZcodeUsageCredentialCurrent } from '../providers/zcode/zcode-usage-credentials'
import { settleSiblingProviderResult } from './service-sibling-provider-result'
import { hasKnownProvenanceChange } from './service-result-policy'
import { resolveMuseCycleState, startMuseUsageFetch } from './service-muse-usage-fetch'
import { resolveDeepSeekCycleState, startDeepSeekUsageFetch } from './service-deepseek-usage-fetch'
import { startCopilotUsageFetch } from './service-copilot-usage-fetch'
import { isIdenticalClaudeObservation } from './service-claude-freshness'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { FullFetchOptions, GatedUsageProvider } from './service-types'

export abstract class RateLimitServiceFullCycleApplication extends RateLimitServiceFullCyclePreparation {
  protected async runFetchAllCycle(signal: AbortSignal, options?: FullFetchOptions): Promise<void> {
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
      resolveConfig: () => this.deepSeekUsage.resolveConfig(),
      getGeneration: () => this.deepSeekUsage.generation.current,
      getLastConfigHash: () => this.deepSeekUsage.generation.lastConfigHash,
      onConfigChanged: (nextHash) => void this.deepSeekUsage.generation.advance(nextHash),
      withFetchingStatus: (prev) => this.withFetchingStatus(prev, 'deepseek'),
      onBeforeFetch: (deepseek) => this.updateState({ ...this.state, deepseek }),
      getCurrent: () => this.state.deepseek
    })
    const fireworksNexusCycle = this.fireworksNexusUsage.startFullCycle(signal, options)
    const copilotTask = startCopilotUsageFetch(this.copilotUsageHost(), signal)
    let prepared
    try {
      prepared = await this.prepareFetchAllCycle(signal, options)
    } finally {
      if (!prepared) {
        museCycle.abort()
        deepseekCycle.abort()
        copilotTask.abort()
        await this.fireworksNexusUsage.stopFullCycle(fireworksNexusCycle)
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
      providerSignals,
      results: [claudeResult, codexResult, opencodeGoResult, kimiResult, miniMaxResult]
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
      !prepared.claudeFetchGated &&
      isCurrent('claude') &&
      claudeGeneration === this.claudeFetchGeneration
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
      !prepared.claudeFetchGated &&
      isCurrent('claude') &&
      claudeGeneration === this.claudeFetchGeneration &&
      claudeProvenance === latestClaudeProvenance &&
      this.isSameClaudeTarget(claudeTarget, this.claudeFetchTarget)
    const shouldApplyOpencode =
      !prepared.opencodeSkipped &&
      isCurrent('opencode-go') &&
      prepared.opencodeGeneration === this.openCodeGoUsage.generation.current
    const shouldApplyKimi = !prepared.kimiDisabled && isCurrent('kimi')
    const shouldApplyMiniMax =
      !prepared.miniMaxDisabled &&
      isCurrent('minimax') &&
      prepared.miniMaxGeneration === this.miniMaxUsage.generation.current

    const nextClaude = shouldApplyClaude
      ? this.resolveClaudeFetchApply(claude, previousState.claude)
      : this.state.claude
    const claudeChanged =
      shouldApplyClaude && !isIdenticalClaudeObservation(this.state.claude, nextClaude)
    if (shouldApplyClaude) {
      this.trackWatchedProviderSettlement('claude', claude)
    }
    if (claudeChanged) {
      const dir = prepared.claudeAuthPreparation?.configDir
      this.rememberUsageReadingAccount('claude', claudeTarget, dir, claudeProvenance)
    }
    if (shouldApplyCodex) {
      this.trackWatchedProviderSettlement('codex', codex)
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
    if (shouldApplyKimi) {
      this.trackWatchedProviderSettlement('kimi', kimi)
    }
    if (shouldApplyMiniMax) {
      this.trackActiveFailureStreak('minimax', miniMax)
    }

    // Both generation and provenance must match before an in-flight Codex result can publish.
    this.updateState({
      ...this.state,
      claude: claudeChanged ? nextClaude : this.state.claude,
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
      kimi: shouldApplyKimi ? this.applyStalePolicy(kimi, previousState.kimi) : this.state.kimi,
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
      deepseekTask.restoreIfAborted()
      return
    }
    const shouldApplyGemini = !prepared.geminiDisabled && isCurrent('gemini')
    const shouldApplyCursor = !prepared.cursorDisabled && isCurrent('cursor')
    const shouldApplyZcode =
      !prepared.zcodeSkipped &&
      isCurrent('zcode') &&
      prepared.zcodeGeneration === this.zcodeUsage.generation.current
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
        ? hasKnownProvenanceChange(previousState.cursor, cursor)
          ? cursor
          : this.applyStalePolicy(cursor, previousState.cursor)
        : this.state.cursor,
      zcode: !shouldApplyZcode
        ? this.state.zcode
        : prepared.zcodeConfigChanged || (zcode.status === 'error' && !sameZcodeAccount)
          ? zcode
          : this.applyStalePolicy(zcode, previousState.zcode)
    })

    // Published separately so slow CLI probes never delay the sibling batch above.
    const [grokSettled, museSettled, deepseekFetch, copilotSettled, vibe] = await Promise.all([
      prepared.grokResultPromise,
      museResultPromise,
      deepseekTask.promise,
      copilotTask.promise,
      prepared.mistralVibeResultPromise
    ])
    if (signal.aborted) {
      deepseekTask.restoreIfAborted()
      return
    }
    const shouldApplyGrok = !prepared.grokDisabled && isCurrent('grok')
    const grok = settleSiblingProviderResult('grok', grokSettled)
    if (shouldApplyGrok) {
      this.trackWatchedProviderSettlement('grok', grok)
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
    const deepseek = resolveDeepSeekCycleState({
      enabledNow: this.isProviderUsageEnabled('deepseek'),
      aborted: deepseekProviderSignal.aborted,
      currentGeneration: this.deepSeekUsage.generation.current,
      fetchGeneration: deepseekFetch.generation,
      configChanged: deepseekFetch.configChanged,
      skipped: deepseekFetch.skipped,
      settled: deepseekFetch.settled,
      beforeFetch: deepseekBeforeFetch,
      current: this.state.deepseek,
      applyStalePolicy,
      onSettled: (reading) => this.trackActiveFailureStreak('deepseek', reading)
    })
    const mistralVibe = this.resolveMistralVibeFetch(vibe, prepared)
    const copilot = copilotTask.resolve(copilotSettled)
    const nextGrok = shouldApplyGrok ? applyStalePolicy(grok, previousState.grok) : this.state.grok
    this.updateState({ ...this.state, grok: nextGrok, muse, deepseek, copilot, mistralVibe })
    await fireworksNexusCycle.promise
  }
}
