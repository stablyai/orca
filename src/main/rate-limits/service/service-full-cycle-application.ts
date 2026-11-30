import { RateLimitServiceFullCyclePreparation } from './service-full-cycle-preparation'
import { isZcodeUsageCredentialCurrent } from '../providers/zcode/zcode-usage-credentials'
import {
  settleSiblingProviderResult,
  type SettledProviderResult
} from './service-sibling-provider-result'
import { disabledUsageSnapshot } from './disabled-usage-snapshot'
import { prepareMuseUsageFetch } from './service-muse-usage-fetch'
import {
  isQoderReadingAuthenticated,
  prepareQoderUsageFetch,
  type QoderRateLimitTarget
} from './service-qoder-usage-fetch'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

function hasKnownProvenanceChange(
  previous: ProviderRateLimits | null,
  fresh: ProviderRateLimits
): boolean {
  const previousProvenance = previous?.usageMetadata?.authProvenance
  const freshProvenance = fresh.usageMetadata?.authProvenance
  return (
    previousProvenance !== undefined &&
    freshProvenance !== undefined &&
    previousProvenance !== freshProvenance
  )
}

export abstract class RateLimitServiceFullCycleApplication extends RateLimitServiceFullCyclePreparation {
  protected async runFetchAllCycle(
    signal: AbortSignal,
    options?: { force?: boolean }
  ): Promise<void> {
    const museBeforeFetch = this.state.muse
    const museEnabled = this.museUsageEnabledResolver?.() ?? true
    const museResultPromise = this.startMuseUsageFetch(signal, museEnabled)
    const qoderGeneration = this.qoderFetchGeneration
    const qoderBeforeFetch = this.state.qoder
    const qoderResultPromise = this.startQoderUsageFetch(signal)
    const prepared = await this.prepareFetchAllCycle(signal, options)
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
      codexStateBeforeFetch,
      codexProvenance,
      codexGeneration,
      opencodeConfigChanged,
      opencodeGeneration,
      miniMaxConfigChanged,
      miniMaxGeneration,
      zcodeConfigChanged,
      zcodeGeneration,
      claudeFetchGated,
      results: [claudeResult, codexResult, opencodeGoResult, kimiResult, miniMaxResult],
      grokResultPromise,
      cursorResultPromise,
      zcodeResultPromise
    } = prepared
    if (signal.aborted) {
      return
    }

    const claude =
      claudeResult.status === 'fulfilled'
        ? claudeResult.value
        : ({
            provider: 'claude',
            session: null,
            weekly: null,
            updatedAt: Date.now(),
            error:
              claudeResult.reason instanceof Error ? claudeResult.reason.message : 'Unknown error',
            status: 'error'
          } satisfies ProviderRateLimits)

    const codex =
      codexResult.status === 'fulfilled'
        ? codexResult.value
        : ({
            provider: 'codex',
            session: null,
            weekly: null,
            updatedAt: Date.now(),
            error:
              codexResult.reason instanceof Error ? codexResult.reason.message : 'Unknown error',
            status: 'error'
          } satisfies ProviderRateLimits)

    const opencodeGo =
      opencodeGoResult.status === 'fulfilled'
        ? opencodeGoResult.value
        : ({
            provider: 'opencode-go',
            session: null,
            weekly: null,
            monthly: null,
            updatedAt: Date.now(),
            error:
              opencodeGoResult.reason instanceof Error
                ? opencodeGoResult.reason.message
                : 'Unknown error',
            status: 'error'
          } satisfies ProviderRateLimits)

    const kimi =
      kimiResult.status === 'fulfilled'
        ? kimiResult.value
        : ({
            provider: 'kimi',
            session: null,
            weekly: null,
            updatedAt: Date.now(),
            error: kimiResult.reason instanceof Error ? kimiResult.reason.message : 'Unknown error',
            status: 'error'
          } satisfies ProviderRateLimits)

    const miniMax =
      miniMaxResult.status === 'fulfilled'
        ? miniMaxResult.value
        : ({
            provider: 'minimax',
            session: null,
            weekly: null,
            updatedAt: Date.now(),
            error:
              miniMaxResult.reason instanceof Error
                ? miniMaxResult.reason.message
                : 'Unknown error',
            status: 'error'
          } satisfies ProviderRateLimits)

    const latestCodexHome = await this.resolveCodexHome(codexTarget)
    const latestClaudeAuthPreparation = await this.claudeAuthPreparationResolver?.(claudeTarget)
    if (signal.aborted) {
      return
    }
    const latestClaudeProvenance = latestClaudeAuthPreparation?.provenance ?? 'system'
    // Skips have no provenance and must not reattribute in-flight usage to System Default (#STA-4422).
    const shouldApplyCodex =
      !codexFetchGated &&
      !latestCodexHome.skip &&
      codexGeneration === this.codexFetchGeneration &&
      codexProvenance === this.getCodexProvenance(codexTarget, latestCodexHome.homePath)
    const codexBecameUnavailable =
      !codexFetchGated && latestCodexHome.skip && codexGeneration === this.codexFetchGeneration
    // Gated Claude made no attempt; passthrough must not advance failure or stale-policy clocks.
    const shouldApplyClaude =
      !claudeFetchGated &&
      claudeGeneration === this.claudeFetchGeneration &&
      claudeProvenance === latestClaudeProvenance &&
      this.isSameClaudeTarget(claudeTarget, this.claudeFetchTarget)
    const shouldApplyOpencode = opencodeGeneration === this.opencodeFetchGeneration
    const shouldApplyMiniMax = miniMaxGeneration === this.minimaxFetchGeneration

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

    // Bind the gate to the Codex reading this cycle published before other providers settle.
    const codexReading = this.state.codex
    const [grokSettled, cursorSettled, zcodeSettled] = await Promise.all([
      grokResultPromise,
      cursorResultPromise,
      zcodeResultPromise
    ])
    if (signal.aborted) {
      return
    }
    const grok = settleSiblingProviderResult('grok', grokSettled)
    const cursor = settleSiblingProviderResult('cursor', cursorSettled)
    const settledZcode = settleSiblingProviderResult('zcode', zcodeSettled)
    const zcode = isZcodeUsageCredentialCurrent(settledZcode)
      ? settledZcode
      : {
          ...settledZcode,
          status: 'unavailable' as const,
          session: null,
          weekly: null,
          monthly: null,
          error: 'ZCode Coding Plan account changed during refresh'
        }
    const shouldApplyZcode = zcodeGeneration === this.zcodeFetchGeneration
    // Discard Cursor stale usage only for a known account change; unidentified transient failures retain their last reading.
    const cursorAccountChanged = hasKnownProvenanceChange(previousState.cursor, cursor)
    const previousZcodeAccount = previousState.zcode?.usageMetadata?.authProvenance
    const zcodeAccount = zcode.usageMetadata?.authProvenance
    const sameZcodeAccount =
      previousZcodeAccount !== undefined &&
      zcodeAccount !== undefined &&
      previousZcodeAccount === zcodeAccount
    this.trackActiveFailureStreak('grok', grok)
    this.trackActiveFailureStreak('cursor', cursor)
    if (shouldApplyZcode) {
      this.trackActiveFailureStreak('zcode', zcode)
    }
    this.updateState({
      ...this.state,
      grok: this.applyStalePolicy(grok, previousState.grok),
      cursor: cursorAccountChanged ? cursor : this.applyStalePolicy(cursor, previousState.cursor),
      zcode: !shouldApplyZcode
        ? this.state.zcode
        : zcodeConfigChanged
          ? zcode
          : zcode.status === 'error' && !sameZcodeAccount
            ? zcode
            : this.applyStalePolicy(zcode, previousState.zcode)
    })

    // Published separately so a slow Muse CLI never delays the sibling batch above.
    const museSettled = await museResultPromise
    if (signal.aborted) {
      return
    }
    const muse = settleSiblingProviderResult('muse', museSettled)
    if (museEnabled) {
      this.trackActiveFailureStreak('muse', muse)
    }
    this.lastCodexFullGate = latestCodexHome.skip
      ? {
          at: Date.now(),
          generation: codexGeneration,
          target: codexTarget,
          reading: codexReading
        }
      : null
    this.updateState({
      ...this.state,
      muse: this.applyStalePolicy(muse, museBeforeFetch)
    })

    // Published separately so Qoder's CLI probe never delays sibling providers.
    const qoderSettled = await qoderResultPromise
    if (signal.aborted) {
      return
    }
    const qoder = settleSiblingProviderResult('qoder', qoderSettled)
    const shouldApplyQoder = qoderGeneration === this.qoderFetchGeneration
    if (shouldApplyQoder) {
      this.trackActiveFailureStreak('qoder', qoder)
      this.qoderAuthConfigured = isQoderReadingAuthenticated(qoder)
      const qoderAccountChanged = hasKnownProvenanceChange(qoderBeforeFetch, qoder)
      this.updateState({
        ...this.state,
        qoder: qoderAccountChanged ? qoder : this.applyStalePolicy(qoder, qoderBeforeFetch)
      })
    }
  }

  // Started before the shared preparation awaits; hidden meters skip the CLI spawn entirely.
  private startMuseUsageFetch(
    signal: AbortSignal,
    enabled: boolean
  ): Promise<SettledProviderResult> {
    const previous = this.state.muse
    const beforeFetch = enabled
      ? this.withFetchingStatus(previous, 'muse')
      : (previous ?? disabledUsageSnapshot('muse'))
    this.updateState({ ...this.state, muse: beforeFetch })
    return prepareMuseUsageFetch(signal, enabled, beforeFetch)
  }

  private startQoderUsageFetch(signal: AbortSignal): Promise<SettledProviderResult> {
    const enabled = this.qoderUsageEnabledResolver?.() ?? true
    const previous = this.state.qoder
    const beforeFetch = enabled
      ? this.withFetchingStatus(previous, 'qoder')
      : (previous ?? disabledUsageSnapshot('qoder'))
    this.updateState({ ...this.state, qoder: beforeFetch })
    const target: QoderRateLimitTarget = this.qoderTargetResolver?.() ?? {
      configDir: null,
      provenance: 'system',
      isManagedAccount: false
    }
    return prepareQoderUsageFetch(signal, enabled, beforeFetch, target)
  }
}
