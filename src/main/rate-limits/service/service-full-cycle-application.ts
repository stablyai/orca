import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isZcodeUsageCredentialCurrent } from '../providers/zcode/zcode-usage-credentials'
import { codexUsageProvenance } from './codex-usage-account'
import { isIdenticalClaudeObservation } from './service-claude-freshness'
import type { FullCycleDeps, FullCyclePreparation } from './service-full-cycle-preparation'
import { resolveMistralVibeCycleState } from './service-mistral-vibe-usage-fetch'
import { resolveMuseCycleState, startMuseUsageFetch } from './service-muse-usage-fetch'
import {
  applyStalePolicy,
  hasKnownProvenanceChange,
  withFetchingStatus
} from './service-result-policy'
import { settleSiblingProviderResult } from './service-sibling-provider-result'
import type { FullFetchOptions, GatedUsageProvider } from './service-types'
import { isSameZcodeAccount, zcodeAccountChangedReading } from './sibling-providers/zcode-usage'
import { isSameUsageTarget } from './usage-reading-source'

/** One read of every provider on the shared queue, applied in batches as they answer. */
export class FullUsageCycle {
  constructor(
    private readonly deps: Omit<FullCycleDeps, 'requeueFull'>,
    private readonly preparation: FullCyclePreparation
  ) {}

  async run(signal: AbortSignal, options?: FullFetchOptions): Promise<void> {
    const { readings, gate, siblings, backoff } = this.deps
    const museBeforeFetch = readings.current.muse
    const museEnabled = gate.isEnabled('muse')
    const museProviderSignal = gate.signal('muse')
    const museCycle = new AbortController()
    const museResultPromise = startMuseUsageFetch({
      signal: AbortSignal.any([signal, museProviderSignal, museCycle.signal]),
      enabled: museEnabled,
      previous: museBeforeFetch,
      hasDisabledMuseOverride: gate.hasDisabledMuseOverride(),
      withFetchingStatus: (prev) => withFetchingStatus(prev, 'muse'),
      onBeforeFetch: (muse) => readings.set('muse', muse)
    })
    const deepseekTask = siblings.deepSeek.startFullCycle(signal, options)
    const bf16Task = siblings.bf16.startFullCycle(signal, options)
    const copilotTask = siblings.copilot.start(signal)
    const restoreTasksIfAborted = (): void => {
      deepseekTask.restoreIfAborted()
      bf16Task.restoreIfAborted()
    }
    let prepared
    try {
      prepared = await this.preparation.prepare(signal, options)
    } finally {
      if (!prepared) {
        museCycle.abort()
        deepseekTask.abort()
        bf16Task.abort()
        copilotTask.abort()
        await Promise.all([
          museResultPromise,
          deepseekTask.promise,
          bf16Task.promise,
          copilotTask.promise
        ])
        restoreTasksIfAborted()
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
      restoreTasksIfAborted()
      return
    }

    const freshClaude = settleSiblingProviderResult('claude', claudeResult)
    const freshCodex = settleSiblingProviderResult('codex', codexResult)
    const settledGo = settleSiblingProviderResult('opencode-go', opencodeGoResult)
    const opencodeGo: ProviderRateLimits =
      opencodeGoResult.status === 'fulfilled' ? settledGo : { ...settledGo, monthly: null }
    const kimi = settleSiblingProviderResult('kimi', kimiResult)
    const miniMax = settleSiblingProviderResult('minimax', miniMaxResult)

    const isCurrent = (provider: GatedUsageProvider): boolean =>
      !providerSignals[provider].aborted && gate.isEnabled(provider)
    const isCodexCurrent = (): boolean =>
      isCurrent('codex') && codexGeneration === this.deps.codex.generation
    const latestCodexHome =
      !codexFetchGated && isCodexCurrent() ? await this.deps.codex.resolveHome(codexTarget) : null
    const gateAt = latestCodexHome?.skip ? Date.now() : codexGateAt
    if (signal.aborted) {
      restoreTasksIfAborted()
      return
    }
    const latestClaudeAuthPreparation =
      !prepared.claudeFetchGated &&
      isCurrent('claude') &&
      claudeGeneration === this.deps.claude.generation
        ? await this.deps.claude.authResolver?.(claudeTarget)
        : undefined
    if (signal.aborted) {
      restoreTasksIfAborted()
      return
    }
    const latestClaudeProvenance = latestClaudeAuthPreparation?.provenance ?? 'system'
    // Skips have no provenance and must not reattribute in-flight usage to System Default (#STA-4422).
    const shouldApplyCodex =
      latestCodexHome !== null &&
      isCodexCurrent() &&
      !latestCodexHome.skip &&
      codexProvenance === codexUsageProvenance(codexTarget, latestCodexHome.homePath)
    const codexBecameUnavailable = latestCodexHome?.skip && isCodexCurrent()
    // Gated Claude made no attempt; passthrough must not advance failure or stale-policy clocks.
    const shouldApplyClaude =
      !prepared.claudeFetchGated &&
      isCurrent('claude') &&
      claudeGeneration === this.deps.claude.generation &&
      claudeProvenance === latestClaudeProvenance &&
      isSameUsageTarget(claudeTarget, this.deps.claude.target)
    const shouldApplyOpencode =
      !prepared.opencodeSkipped &&
      isCurrent('opencode-go') &&
      prepared.opencodeGeneration === siblings.openCodeGo.generation.current
    const shouldApplyKimi = !prepared.kimiDisabled && isCurrent('kimi')
    const shouldApplyMiniMax =
      !prepared.miniMaxDisabled &&
      isCurrent('minimax') &&
      prepared.miniMaxGeneration === siblings.miniMax.generation.current

    const nextClaude = shouldApplyClaude
      ? this.deps.claude.resolveFetched(freshClaude, previousState.claude)
      : readings.current.claude
    const claudeChanged =
      shouldApplyClaude && !isIdenticalClaudeObservation(readings.current.claude, nextClaude)
    if (shouldApplyClaude) {
      backoff.trackWatched('claude', freshClaude)
    }
    if (claudeChanged) {
      const dir = prepared.claudeAuthPreparation?.configDir
      this.deps.claude.rememberReadingSource(claudeTarget, dir, claudeProvenance)
    }
    if (shouldApplyCodex) {
      backoff.trackWatched('codex', freshCodex)
      this.deps.codex.rememberReadingSource(codexTarget, prepared.codexHomePath, codexProvenance)
    }
    if (shouldApplyOpencode) {
      backoff.track('opencode-go', opencodeGo)
    }
    if (shouldApplyKimi) {
      backoff.trackWatched('kimi', kimi)
    }
    if (shouldApplyMiniMax) {
      backoff.track('minimax', miniMax)
    }

    // Both generation and provenance must match before an in-flight Codex result can publish.
    readings.update({
      ...readings.current,
      claude: claudeChanged ? nextClaude : readings.current.claude,
      codex: shouldApplyCodex
        ? applyStalePolicy(freshCodex, previousState.codex)
        : codexBecameUnavailable
          ? codexStateBeforeFetch
          : readings.current.codex,
      opencodeGo: shouldApplyOpencode
        ? prepared.opencodeConfigChanged
          ? opencodeGo
          : applyStalePolicy(opencodeGo, previousState.opencodeGo)
        : readings.current.opencodeGo,
      kimi: shouldApplyKimi ? applyStalePolicy(kimi, previousState.kimi) : readings.current.kimi,
      minimax: shouldApplyMiniMax
        ? prepared.miniMaxConfigChanged
          ? miniMax
          : applyStalePolicy(miniMax, previousState.minimax)
        : readings.current.minimax
    })

    this.deps.codex.lastFullGate =
      gateAt !== null && isCodexCurrent()
        ? {
            at: gateAt,
            generation: codexGeneration,
            target: codexTarget,
            reading: readings.current.codex
          }
        : null
    const [geminiSettled, cursorSettled, zcodeSettled] = await Promise.all([
      prepared.geminiResultPromise,
      prepared.cursorResultPromise,
      prepared.zcodeResultPromise
    ])
    if (signal.aborted) {
      restoreTasksIfAborted()
      return
    }
    const shouldApplyGemini = !prepared.geminiDisabled && isCurrent('gemini')
    const shouldApplyCursor = !prepared.cursorDisabled && isCurrent('cursor')
    const shouldApplyZcode =
      !prepared.zcodeSkipped &&
      isCurrent('zcode') &&
      prepared.zcodeGeneration === siblings.zcode.generation.current
    const gemini = settleSiblingProviderResult('gemini', geminiSettled)
    const cursor = settleSiblingProviderResult('cursor', cursorSettled)
    const settledZcode = settleSiblingProviderResult('zcode', zcodeSettled)
    const zcode =
      shouldApplyZcode && !isZcodeUsageCredentialCurrent(settledZcode)
        ? zcodeAccountChangedReading(settledZcode)
        : settledZcode
    if (shouldApplyGemini) {
      backoff.track('gemini', gemini)
    }
    if (shouldApplyCursor) {
      backoff.track('cursor', cursor)
    }
    if (shouldApplyZcode) {
      backoff.track('zcode', zcode)
    }
    readings.update({
      ...readings.current,
      gemini: shouldApplyGemini
        ? applyStalePolicy(gemini, previousState.gemini)
        : readings.current.gemini,
      cursor: shouldApplyCursor
        ? hasKnownProvenanceChange(previousState.cursor, cursor)
          ? cursor
          : applyStalePolicy(cursor, previousState.cursor)
        : readings.current.cursor,
      zcode: !shouldApplyZcode
        ? readings.current.zcode
        : prepared.zcodeConfigChanged ||
            (zcode.status === 'error' && !isSameZcodeAccount(previousState.zcode, zcode))
          ? zcode
          : applyStalePolicy(zcode, previousState.zcode)
    })

    // Published separately so slow CLI probes never delay the sibling batch above.
    const [grokSettled, museSettled, deepseekFetch, bf16Fetch, copilotSettled, vibe] =
      await Promise.all([
        prepared.grokResultPromise,
        museResultPromise,
        deepseekTask.promise,
        bf16Task.promise,
        copilotTask.promise,
        prepared.mistralVibeResultPromise
      ])
    if (signal.aborted) {
      restoreTasksIfAborted()
      return
    }
    const shouldApplyGrok = !prepared.grokDisabled && isCurrent('grok')
    const grok = settleSiblingProviderResult('grok', grokSettled)
    if (shouldApplyGrok) {
      backoff.trackWatched('grok', grok)
    }
    const muse = resolveMuseCycleState({
      museEnabledAtStart: museEnabled,
      museEnabledNow: gate.isEnabled('muse'),
      aborted: museProviderSignal.aborted,
      settled: museSettled,
      beforeFetch: museBeforeFetch,
      current: readings.current.muse,
      hasDisabledMuseOverride: gate.hasDisabledMuseOverride(),
      applyStalePolicy,
      onSettled: (reading) => backoff.track('muse', reading)
    })
    const deepseek = deepseekTask.resolve(deepseekFetch)
    const bf16 = bf16Task.resolve(bf16Fetch)
    const mistralVibe = resolveMistralVibeCycleState({
      enabledNow: gate.isEnabled('mistral-vibe'),
      aborted: providerSignals['mistral-vibe'].aborted,
      settled: vibe,
      beforeFetch: previousState.mistralVibe,
      current: readings.current.mistralVibe,
      onSettled: (reading) => backoff.track('mistral-vibe', reading)
    })
    const copilot = copilotTask.resolve(copilotSettled)
    readings.update({
      ...readings.current,
      grok: shouldApplyGrok ? applyStalePolicy(grok, previousState.grok) : readings.current.grok,
      muse,
      deepseek,
      bf16,
      copilot,
      mistralVibe
    })
  }
}
