import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isZcodeUsageCredentialCurrent } from '../providers/zcode/zcode-usage-credentials'
import { codexUsageProvenance } from './codex-usage-account'
import { isIdenticalClaudeObservation } from './service-claude-freshness'
import { resolveDeepSeekCycleState, startDeepSeekUsageFetch } from './service-deepseek-usage-fetch'
import type { FullCycleDeps, FullCyclePreparation } from './service-full-cycle-preparation'
import { resolveMistralVibeCycleState } from './service-mistral-vibe-usage-fetch'
import { resolveMuseCycleState, startMuseUsageFetch } from './service-muse-usage-fetch'
import { resolveQoderCycleState } from './service-qoder-usage-fetch'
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
    const museGeneration = this.deps.muse.generation
    const museCycle = new AbortController()
    const museResultPromise = startMuseUsageFetch({
      signal: AbortSignal.any([signal, museProviderSignal, museCycle.signal]),
      enabled: museEnabled,
      previous: museBeforeFetch,
      hasDisabledMuseOverride: gate.hasDisabledMuseOverride(),
      withFetchingStatus: (prev) => withFetchingStatus(prev, 'muse'),
      onBeforeFetch: (muse) => readings.set('muse', muse)
    })
    const deepseekBeforeFetch = readings.current.deepseek
    const deepseekProviderSignal = gate.signal('deepseek')
    const deepseekCycle = new AbortController()
    const deepseekTask = startDeepSeekUsageFetch({
      signal: AbortSignal.any([signal, deepseekProviderSignal, deepseekCycle.signal]),
      enabled: gate.isEnabled('deepseek'),
      rateLimitedUntilMs: !options?.force
        ? deepseekBeforeFetch?.usageMetadata?.retryAtMs
        : undefined,
      previous: deepseekBeforeFetch,
      resolveConfig: () => siblings.deepSeek.resolveConfig(),
      getGeneration: () => siblings.deepSeek.generation.current,
      getLastConfigHash: () => siblings.deepSeek.generation.lastConfigHash,
      onConfigChanged: (nextHash) => void siblings.deepSeek.generation.advance(nextHash),
      withFetchingStatus: (prev) => withFetchingStatus(prev, 'deepseek'),
      onBeforeFetch: (deepseek) => readings.set('deepseek', deepseek),
      getCurrent: () => readings.current.deepseek
    })
    const copilotTask = siblings.copilot.start(signal)
    let prepared
    try {
      prepared = await this.preparation.prepare(signal, options)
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
      providerSignals,
      results: [claudeResult, codexResult, opencodeGoResult, kimiResult, miniMaxResult]
    } = prepared
    if (signal.aborted) {
      deepseekTask.restoreIfAborted()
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
      deepseekTask.restoreIfAborted()
      return
    }
    const latestClaudeAuthPreparation =
      !prepared.claudeFetchGated &&
      isCurrent('claude') &&
      claudeGeneration === this.deps.claude.generation
        ? await this.deps.claude.authResolver?.(claudeTarget)
        : undefined
    if (signal.aborted) {
      deepseekTask.restoreIfAborted()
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
      deepseekTask.restoreIfAborted()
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
      backoff.trackWatched('grok', grok)
    }
    const muse = resolveMuseCycleState({
      museEnabledAtStart: museEnabled,
      museEnabledNow: gate.isEnabled('muse'),
      aborted: museProviderSignal.aborted || museGeneration !== this.deps.muse.generation,
      settled: museSettled,
      beforeFetch: museBeforeFetch,
      current: readings.current.muse,
      hasDisabledMuseOverride: gate.hasDisabledMuseOverride(),
      applyStalePolicy,
      onSettled: (reading) => backoff.track('muse', reading)
    })
    const deepseek = resolveDeepSeekCycleState({
      enabledNow: gate.isEnabled('deepseek'),
      aborted: deepseekProviderSignal.aborted,
      currentGeneration: siblings.deepSeek.generation.current,
      fetchGeneration: deepseekFetch.generation,
      configChanged: deepseekFetch.configChanged,
      skipped: deepseekFetch.skipped,
      settled: deepseekFetch.settled,
      beforeFetch: deepseekBeforeFetch,
      current: readings.current.deepseek,
      applyStalePolicy,
      onSettled: (reading) => backoff.track('deepseek', reading)
    })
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
      copilot,
      mistralVibe
    })

    // Qoder's PTY probe can be much slower; publish the completed providers before waiting on it.
    const qoderSettled = await prepared.qoderResultPromise
    if (signal.aborted) {
      deepseekTask.restoreIfAborted()
      return
    }
    const qoder = resolveQoderCycleState({
      enabledNow: gate.isEnabled('qoder'),
      aborted: providerSignals.qoder.aborted,
      settled: qoderSettled,
      beforeFetch: previousState.qoder,
      current: readings.current.qoder,
      onSettled: (reading) => backoff.track('qoder', reading)
    })
    readings.update({
      ...readings.current,
      qoder
    })
  }
}
