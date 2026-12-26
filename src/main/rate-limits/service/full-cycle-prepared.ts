import type { SettledProviderResult } from './service-sibling-provider-result'
import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
import type { GatedUsageProvider, InternalRateLimitState } from './service-types'
import type { NormalizedClaudeAccountSelectionTarget } from '../../claude-accounts/selection/runtime-selection'
import type { NormalizedCodexAccountSelectionTarget } from '../../../shared/agent-accounts/codex/codex-selection-lane'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

export type FetchAllCyclePrepared = SiblingProviderFetches & {
  claudeTarget: NormalizedClaudeAccountSelectionTarget
  claudeGeneration: number
  claudeAuthPreparation: ClaudeRuntimeAuthPreparation | undefined
  claudeProvenance: string
  codexTarget: NormalizedCodexAccountSelectionTarget
  previousState: InternalRateLimitState
  codexFetchGated: boolean
  codexGateAt: number | null
  codexStateBeforeFetch: ProviderRateLimits | null
  codexProvenance: string | null
  codexHomePath: string | null
  codexGeneration: number
  opencodeConfigChanged: boolean
  opencodeGeneration: number
  opencodeSkipped: boolean
  kimiDisabled: boolean
  miniMaxConfigChanged: boolean
  miniMaxGeneration: number
  miniMaxDisabled: boolean
  grokDisabled: boolean
  geminiDisabled: boolean
  cursorDisabled: boolean
  ollamaDisabled: boolean
  zcodeConfigChanged: boolean
  zcodeGeneration: number
  ollamaGeneration: number
  ollamaResultPromise: Promise<SettledProviderResult>
  zcodeSkipped: boolean
  claudeFetchGated: boolean
  providerSignals: Record<GatedUsageProvider, AbortSignal>
  results: [
    PromiseSettledResult<ProviderRateLimits>,
    PromiseSettledResult<ProviderRateLimits>,
    PromiseSettledResult<ProviderRateLimits>,
    PromiseSettledResult<ProviderRateLimits>,
    PromiseSettledResult<ProviderRateLimits>
  ]
}

export type SiblingProviderFetches = {
  grokResultPromise: Promise<SettledProviderResult>
  geminiResultPromise: Promise<SettledProviderResult>
  mistralVibeResultPromise: Promise<SettledProviderResult> | null
  cursorResultPromise: Promise<SettledProviderResult>
  zcodeResultPromise: Promise<SettledProviderResult>
}
