import { RateLimitServiceFullCyclePreparation } from './service-full-cycle-preparation'
import { isZcodeUsageCredentialCurrent } from '../providers/zcode/zcode-usage-credentials'
import {
  settleSiblingProviderResult,
  type SettledProviderResult
} from './service-sibling-provider-result'
import { disabledUsageSnapshot, providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import { prepareMuseUsageFetch } from './service-muse-usage-fetch'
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
    const museEnabled = this.isProviderUsageEnabled('muse')
    const museProviderSignal = this.providerUsageAbortSignal('muse')
    const museResultPromise = this.startMuseUsageFetch(
      this.providerUsageFetchSignal('muse', signal),
      museEnabled
    )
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
      codexDisabled,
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
      cursorDisabled,
      zcodeConfigChanged,
      zcodeGeneration,
      zcodeSkipped,
      antigravityGeneration,
      antigravityEnabled,
      antigravityFetchGated,
      claudeFetchGated,
      providerSignals,
      results: [claudeResult, codexResult, opencodeGoResult, kimiResult, miniMaxResult],
      grokResultPromise,
      cursorResultPromise,
      zcodeResultPromise,
      antigravityResultPromise
    } = prepared
    if (signal.aborted) {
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

    const latestCodexHome = codexFetchGated
      ? { skip: true, homePath: null }
      : await this.resolveCodexHome(codexTarget)
    const latestClaudeAuthPreparation = claudeFetchGated
      ? undefined
      : await this.claudeAuthPreparationResolver?.(claudeTarget)
    if (signal.aborted) {
      return
    }
    const latestClaudeProvenance = latestClaudeAuthPreparation?.provenance ?? 'system'
    const claudeEnabledNow = this.isProviderUsageEnabled('claude')
    const codexEnabledNow = this.isProviderUsageEnabled('codex')
    const opencodeEnabledNow = this.isProviderUsageEnabled('opencode-go')
    const miniMaxEnabledNow = this.isProviderUsageEnabled('minimax')
    // Skips have no provenance and must not reattribute in-flight usage to System Default (#STA-4422).
    const shouldApplyCodex =
      !codexFetchGated &&
      codexEnabledNow &&
      !providerSignals.codex.aborted &&
      !latestCodexHome.skip &&
      codexGeneration === this.codexFetchGeneration &&
      codexProvenance === this.getCodexProvenance(codexTarget, latestCodexHome.homePath)
    const codexBecameUnavailable =
      !codexFetchGated &&
      codexEnabledNow &&
      latestCodexHome.skip &&
      codexGeneration === this.codexFetchGeneration
    // Gated Claude made no attempt; passthrough must not advance failure or stale-policy clocks.
    const shouldApplyClaude =
      !claudeFetchGated &&
      claudeEnabledNow &&
      !providerSignals.claude.aborted &&
      claudeGeneration === this.claudeFetchGeneration &&
      claudeProvenance === latestClaudeProvenance &&
      this.isSameClaudeTarget(claudeTarget, this.claudeFetchTarget)
    const shouldApplyOpencode =
      !opencodeSkipped &&
      opencodeEnabledNow &&
      !providerSignals['opencode-go'].aborted &&
      opencodeGeneration === this.opencodeFetchGeneration
    const shouldApplyMiniMax =
      !miniMaxDisabled &&
      miniMaxEnabledNow &&
      !providerSignals.minimax.aborted &&
      miniMaxGeneration === this.minimaxFetchGeneration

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
      claude: !claudeEnabledNow
        ? this.state.claude?.updatedAt
          ? this.state.claude
          : providerDisabledUsageSnapshot('claude')
        : shouldApplyClaude
          ? this.resolveClaudeFetchApply(claude, previousState.claude)
          : this.state.claude,
      codex: !codexEnabledNow
        ? this.state.codex?.updatedAt
          ? this.state.codex
          : providerDisabledUsageSnapshot('codex')
        : shouldApplyCodex
          ? this.applyStalePolicy(codex, previousState.codex)
          : codexBecameUnavailable
            ? codexStateBeforeFetch
            : this.state.codex,
      opencodeGo:
        !opencodeEnabledNow || this.providerUsageGate.isConfiguredOnlySkipped('opencode-go')
          ? providerDisabledUsageSnapshot('opencode-go')
          : shouldApplyOpencode
            ? opencodeConfigChanged
              ? opencodeGo
              : this.applyStalePolicy(opencodeGo, previousState.opencodeGo)
            : this.state.opencodeGo,
      kimi: this.applyStalePolicy(kimi, previousState.kimi),
      minimax: !miniMaxEnabledNow
        ? providerDisabledUsageSnapshot('minimax')
        : shouldApplyMiniMax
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
    const grokEnabledNow = this.isProviderUsageEnabled('grok')
    const cursorEnabledNow = this.isProviderUsageEnabled('cursor')
    const zcodeEnabledNow = this.isProviderUsageEnabled('zcode')
    const shouldApplyGrok = !grokDisabled && grokEnabledNow && !providerSignals.grok.aborted
    const shouldApplyCursor = !cursorDisabled && cursorEnabledNow && !providerSignals.cursor.aborted
    const grok = settleSiblingProviderResult('grok', grokSettled)
    const cursor = settleSiblingProviderResult('cursor', cursorSettled)
    const settledZcode = settleSiblingProviderResult('zcode', zcodeSettled)
    const zcode =
      !zcodeSkipped && !isZcodeUsageCredentialCurrent(settledZcode)
        ? {
            ...settledZcode,
            status: 'unavailable' as const,
            session: null,
            weekly: null,
            monthly: null,
            error: 'ZCode Coding Plan account changed during refresh'
          }
        : settledZcode
    const shouldApplyZcode =
      !zcodeSkipped &&
      zcodeEnabledNow &&
      !providerSignals.zcode.aborted &&
      zcodeGeneration === this.zcodeFetchGeneration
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
    if (shouldApplyCursor) {
      this.trackActiveFailureStreak('cursor', cursor)
    }
    if (shouldApplyZcode) {
      this.trackActiveFailureStreak('zcode', zcode)
    }
    this.updateState({
      ...this.state,
      grok: !grokEnabledNow
        ? providerDisabledUsageSnapshot('grok')
        : shouldApplyGrok
          ? this.applyStalePolicy(grok, previousState.grok)
          : this.state.grok,
      cursor: !cursorEnabledNow
        ? providerDisabledUsageSnapshot('cursor')
        : shouldApplyCursor
          ? cursorAccountChanged
            ? cursor
            : this.applyStalePolicy(cursor, previousState.cursor)
          : this.state.cursor,
      zcode:
        !zcodeEnabledNow || this.providerUsageGate.isConfiguredOnlySkipped('zcode')
          ? providerDisabledUsageSnapshot('zcode')
          : !shouldApplyZcode
            ? this.state.zcode
            : zcodeConfigChanged
              ? zcode
              : zcode.status === 'error' && !sameZcodeAccount
                ? zcode
                : this.applyStalePolicy(zcode, previousState.zcode)
    })

    // Published separately so slow CLI probes never delay the sibling batch above.
    const [museSettled, antigravitySettled] = await Promise.all([
      museResultPromise,
      antigravityResultPromise
    ])
    if (signal.aborted) {
      return
    }
    const museEnabledNow = this.isProviderUsageEnabled('muse')
    const shouldApplyMuse = museEnabled && museEnabledNow && !museProviderSignal.aborted
    const muse = settleSiblingProviderResult('muse', museSettled)
    if (shouldApplyMuse) {
      this.trackActiveFailureStreak('muse', muse)
    }
    const shouldApplyAntigravity =
      antigravityEnabled &&
      !antigravityFetchGated &&
      antigravitySettled !== null &&
      this.isAntigravityUsageEnabled() &&
      antigravityGeneration === this.antigravityFetchGeneration
    const antigravity = shouldApplyAntigravity
      ? settleSiblingProviderResult('antigravity', antigravitySettled)
      : null
    if (antigravity) {
      this.trackActiveFailureStreak('antigravity', antigravity)
    }
    this.lastCodexFullGate =
      !codexDisabled && latestCodexHome.skip
        ? {
            at: Date.now(),
            generation: codexGeneration,
            target: codexTarget,
            reading: codexReading
          }
        : null
    this.updateState({
      ...this.state,
      muse: !museEnabledNow
        ? this.providerUsageGate.hasDisabledMuseOverride()
          ? (museBeforeFetch ?? disabledUsageSnapshot('muse'))
          : providerDisabledUsageSnapshot('muse')
        : shouldApplyMuse
          ? this.applyStalePolicy(muse, museBeforeFetch)
          : this.state.muse,
      antigravity: !this.isAntigravityUsageEnabled()
        ? null
        : antigravity
          ? hasKnownProvenanceChange(previousState.antigravity, antigravity)
            ? antigravity
            : this.applyStalePolicy(antigravity, previousState.antigravity)
          : this.state.antigravity
    })
  }

  // Started before the shared preparation awaits; hidden meters skip the CLI spawn entirely.
  private startMuseUsageFetch(
    signal: AbortSignal,
    enabled: boolean
  ): Promise<SettledProviderResult> {
    const previous = this.state.muse
    const beforeFetch = enabled
      ? this.withFetchingStatus(previous, 'muse')
      : this.providerUsageGate.hasDisabledMuseOverride()
        ? (previous ?? disabledUsageSnapshot('muse'))
        : providerDisabledUsageSnapshot('muse')
    if (beforeFetch !== previous) {
      this.updateState({ ...this.state, muse: beforeFetch })
    }
    return prepareMuseUsageFetch(signal, enabled, beforeFetch)
  }
}
