import { ZCODE_PLAN_SITE_BASE_URLS } from '../../../shared/agent-accounts/usage-credentials/zcode-plan-sites'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import type {
  ActiveRateLimitProvider,
  InternalRateLimitState,
  ZcodePlanResolvedConfig
} from './service-types'

export function resolveZcodePlanCredential(
  result: ZcodePlanResolvedConfig
): { apiKey: string; baseUrl: string } | null {
  return result.config.apiKey
    ? {
        apiKey: result.config.apiKey,
        baseUrl: ZCODE_PLAN_SITE_BASE_URLS[result.config.site]
      }
    : null
}

// No Go credential: OpenCode may still bill other API keys, so its spend can stand in for Go windows.
// Written each skipped poll, so the spend slot is rewritten and refreshed every cycle; a set
// updatedAt lets a hidden-then-shown slot be suspended and restored like any reading.
function openCodeWithoutGo(): ProviderRateLimits {
  return {
    ...providerDisabledUsageSnapshot('opencode-go'),
    updatedAt: Date.now(),
    usageMetadata: { apiKeyBilling: true }
  }
}

export function buildFullCycleStartState(options: {
  previousState: InternalRateLimitState
  claude: ProviderRateLimits | null
  codexDisabled: boolean
  codexFetchGated: boolean
  codexStateBeforeFetch: ProviderRateLimits | null
  opencodeSkipped: boolean
  opencodeMissingCredential: boolean
  opencodeConfigChanged: boolean
  kimiDisabled: boolean
  miniMaxDisabled: boolean
  miniMaxConfigChanged: boolean
  grokDisabled: boolean
  geminiDisabled: boolean
  cursorDisabled: boolean
  mistralVibeSkipped: boolean
  perplexityDisabled: boolean
  zcodeSkipped: boolean
  zcodeMissingCredential: boolean
  zcodeConfigChanged: boolean
  withFetchingStatus: (
    limits: ProviderRateLimits | null,
    provider: ActiveRateLimitProvider
  ) => ProviderRateLimits
}): InternalRateLimitState {
  const { previousState, withFetchingStatus } = options
  const startSlot = (
    skipped: boolean,
    provider: ActiveRateLimitProvider,
    previous: ProviderRateLimits | null,
    reset = false
  ): ProviderRateLimits | null =>
    skipped ? previous : withFetchingStatus(reset ? null : previous, provider)
  return {
    ...previousState,
    claude: options.claude,
    codex: options.codexDisabled
      ? previousState.codex
      : options.codexFetchGated
        ? options.codexStateBeforeFetch
        : withFetchingStatus(previousState.codex, 'codex'),
    opencodeGo: startSlot(
      options.opencodeSkipped,
      'opencode-go',
      options.opencodeMissingCredential ? openCodeWithoutGo() : previousState.opencodeGo,
      options.opencodeConfigChanged
    ),
    kimi: startSlot(options.kimiDisabled, 'kimi', previousState.kimi),
    minimax: startSlot(
      options.miniMaxDisabled,
      'minimax',
      previousState.minimax,
      options.miniMaxConfigChanged
    ),
    grok: startSlot(options.grokDisabled, 'grok', previousState.grok),
    gemini: startSlot(options.geminiDisabled, 'gemini', previousState.gemini),
    cursor: startSlot(options.cursorDisabled, 'cursor', previousState.cursor),
    mistralVibe: startSlot(options.mistralVibeSkipped, 'mistral-vibe', previousState.mistralVibe),
    perplexity: startSlot(options.perplexityDisabled, 'perplexity', previousState.perplexity),
    zcode: startSlot(
      options.zcodeSkipped,
      'zcode',
      options.zcodeMissingCredential ? providerDisabledUsageSnapshot('zcode') : previousState.zcode,
      options.zcodeConfigChanged
    )
  }
}
