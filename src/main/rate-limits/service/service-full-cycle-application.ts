import { RateLimitServiceFullCyclePreparation } from './service-full-cycle-preparation'
import { isZcodeUsageCredentialCurrent } from '../providers/zcode/zcode-usage-credentials'
import { settleSiblingProviderResult } from './service-sibling-provider-result'
import { hasKnownProvenanceChange } from './service-result-policy'
import {
  publishLateParallelUsageReadings,
  restoreIfParallelUsageAborted,
  startEarlyParallelUsageFetches,
  type EarlyParallelUsageHost,
  type LateParallelUsageHost
} from './service-full-cycle-parallel-providers'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { GatedUsageProvider } from './service-types'

export abstract class RateLimitServiceFullCycleApplication extends RateLimitServiceFullCyclePreparation {
  protected async runFetchAllCycle(
    signal: AbortSignal,
    options?: { force?: boolean }
  ): Promise<void> {
    const parallel = startEarlyParallelUsageFetches(
      this as unknown as EarlyParallelUsageHost,
      signal,
      options
    )
    let prepared
    try {
      prepared = await this.prepareFetchAllCycle(signal, options)
    } finally {
      await parallel.abortIfPrepareFailed(prepared)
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
      restoreIfParallelUsageAborted(parallel.deepseekTask, parallel.xiaomiMimoTask)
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
      restoreIfParallelUsageAborted(parallel.deepseekTask, parallel.xiaomiMimoTask)
      return
    }
    const latestClaudeAuthPreparation =
      !prepared.claudeFetchGated &&
      isCurrent('claude') &&
      claudeGeneration === this.claudeFetchGeneration
        ? await this.claudeAuthPreparationResolver?.(claudeTarget)
        : undefined
    if (signal.aborted) {
      restoreIfParallelUsageAborted(parallel.deepseekTask, parallel.xiaomiMimoTask)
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
    const shouldApplyKimi = !prepared.kimiDisabled && isCurrent('kimi')
    const shouldApplyMiniMax =
      !prepared.miniMaxDisabled &&
      isCurrent('minimax') &&
      prepared.miniMaxGeneration === this.minimaxFetchGeneration

    if (shouldApplyClaude) {
      this.trackWatchedProviderSettlement('claude', claude)
      this.rememberUsageReadingAccount(
        'claude',
        claudeTarget,
        prepared.claudeAuthPreparation?.configDir,
        claudeProvenance
      )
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
      restoreIfParallelUsageAborted(parallel.deepseekTask, parallel.xiaomiMimoTask)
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

    await publishLateParallelUsageReadings({
      host: this as unknown as LateParallelUsageHost,
      signal,
      prepared,
      parallel,
      previousState
    })
  }
}
