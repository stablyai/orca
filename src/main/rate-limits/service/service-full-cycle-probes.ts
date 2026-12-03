import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
import type { NormalizedClaudeAccountSelectionTarget } from '../../claude-accounts/selection/runtime-selection'
import type { NormalizedCodexAccountSelectionTarget } from '../../../shared/agent-accounts/codex/codex-selection-lane'
import type { UsageReadingAccount } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { RateLimitServiceAntigravityAccounts } from './service-antigravity-accounts'
import {
  EMPTY_MINIMAX_CONFIG_RESULT,
  EMPTY_OPENCODE_GO_CONFIG,
  EMPTY_ZCODE_PLAN_CONFIG_RESULT
} from './service-full-cycle-fetchers'
import type {
  GatedUsageProvider,
  MiniMaxResolvedConfig,
  OpenCodeGoResolvedConfig,
  ZcodePlanResolvedConfig
} from './service-types'

export type FullCycleConfigProbe = {
  providerSignals: Record<GatedUsageProvider, AbortSignal>
  force: boolean
  isBlocked: (provider: GatedUsageProvider) => boolean
  claudeDisabledAtStart: boolean
  claudeTarget: NormalizedClaudeAccountSelectionTarget
  claudeGeneration: number
  claudeAuthPreparation: ClaudeRuntimeAuthPreparation | undefined
  claudeProvenance: string
  codexTarget: NormalizedCodexAccountSelectionTarget
  codexGeneration: number
  codexHome: { skip: boolean; homePath: string | null; readingAccount?: UsageReadingAccount }
  codexGateAt: number | null
  opencodeBlockedBeforeProbe: boolean
  openCodeGoConfig: OpenCodeGoResolvedConfig
  miniMaxConfigResult: MiniMaxResolvedConfig
  zcodeBlockedBeforeProbe: boolean
  zcodePlanConfigResult: ZcodePlanResolvedConfig
}

export abstract class RateLimitServiceFullCycleProbes extends RateLimitServiceAntigravityAccounts {
  /** Probes account homes and sibling configs, requeueing when identities moved mid-probe. */
  protected async probeFullCycleConfigs(
    signal: AbortSignal,
    options?: { force?: boolean }
  ): Promise<FullCycleConfigProbe | null> {
    const providerSignals = this.providerUsageGate.captureAllSignals()
    const force = options?.force === true
    const isBlocked = (p: GatedUsageProvider): boolean =>
      providerSignals[p].aborted || !this.isProviderUsageEnabled(p)
    const claudeDisabledAtStart = isBlocked('claude')
    const [opencodeGen0, miniMaxGen0, zcodeGen0] = [
      this.opencodeFetchGeneration,
      this.minimaxFetchGeneration,
      this.zcodeFetchGeneration
    ]
    // Capture identities before awaits so a switch cannot reattribute the old credentials.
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
    // Gate only Codex, never siblings, when its runtime is skipped (#STA-4422).
    const codexDisabledBeforeProbe = isBlocked('codex')
    const codexHome = codexDisabledBeforeProbe
      ? { skip: true, homePath: null }
      : await this.resolveCodexHome(codexTarget)
    const codexGateAt = !codexDisabledBeforeProbe && codexHome.skip ? Date.now() : null
    if (signal.aborted) {
      return null
    }
    // Evaluate configured-only policies right before each probe so mid-prep changes take effect.
    const shouldSkipProbe = (provider: 'opencode-go' | 'zcode'): boolean =>
      providerSignals[provider].aborted ||
      this.providerUsageGate.isConfiguredOnlyPreSkipped(
        provider,
        this.providerUsageGate.getPolicy(provider, this.usageViewers > 0),
        force
      )
    const opencodeBlockedBeforeProbe = shouldSkipProbe('opencode-go')
    const openCodeGoConfig = opencodeBlockedBeforeProbe
      ? EMPTY_OPENCODE_GO_CONFIG
      : await this.resolveOpenCodeGoConfig()
    if (signal.aborted) {
      return null
    }
    const miniMaxConfigResult = isBlocked('minimax')
      ? EMPTY_MINIMAX_CONFIG_RESULT
      : await this.resolveMiniMaxConfig()
    if (signal.aborted) {
      return null
    }
    const zcodeBlockedBeforeProbe = shouldSkipProbe('zcode')
    const zcodePlanConfigResult = zcodeBlockedBeforeProbe
      ? EMPTY_ZCODE_PLAN_CONFIG_RESULT
      : await this.resolveZcodePlanConfig()
    if (signal.aborted) {
      return null
    }
    if (
      claudeGeneration !== this.claudeFetchGeneration ||
      codexGeneration !== this.codexFetchGeneration ||
      opencodeGen0 !== this.opencodeFetchGeneration ||
      miniMaxGen0 !== this.minimaxFetchGeneration ||
      zcodeGen0 !== this.zcodeFetchGeneration
    ) {
      // Retry through the existing queue with current account homes and credentials.
      this.fullFetchQueued ??= { force: options?.force ?? false }
      return null
    }
    return {
      providerSignals,
      force,
      isBlocked,
      claudeDisabledAtStart,
      claudeTarget,
      claudeGeneration,
      claudeAuthPreparation,
      claudeProvenance,
      codexTarget,
      codexGeneration,
      codexHome,
      codexGateAt,
      opencodeBlockedBeforeProbe,
      openCodeGoConfig,
      miniMaxConfigResult,
      zcodeBlockedBeforeProbe,
      zcodePlanConfigResult
    }
  }
}
