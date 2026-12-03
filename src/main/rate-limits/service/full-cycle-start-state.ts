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

export function buildFullCycleStartState(options: {
  previousState: InternalRateLimitState
  claude: ProviderRateLimits | null
  codexDisabled: boolean
  codexFetchGated: boolean
  codexStateBeforeFetch: ProviderRateLimits | null
  opencodeSkipped: boolean
  opencodeMissingCredential: boolean
  opencodeConfigChanged: boolean
  miniMaxDisabled: boolean
  miniMaxConfigChanged: boolean
  kimchiFetchGated: boolean
  grokDisabled: boolean
  cursorDisabled: boolean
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
      options.opencodeMissingCredential
        ? providerDisabledUsageSnapshot('opencode-go')
        : previousState.opencodeGo,
      options.opencodeConfigChanged
    ),
    kimi: withFetchingStatus(previousState.kimi, 'kimi'),
    kimchi: options.kimchiFetchGated
      ? previousState.kimchi
      : withFetchingStatus(previousState.kimchi, 'kimchi'),
    minimax: startSlot(
      options.miniMaxDisabled,
      'minimax',
      previousState.minimax,
      options.miniMaxConfigChanged
    ),
    grok: startSlot(options.grokDisabled, 'grok', previousState.grok),
    cursor: startSlot(options.cursorDisabled, 'cursor', previousState.cursor),
    zcode: startSlot(
      options.zcodeSkipped,
      'zcode',
      options.zcodeMissingCredential ? providerDisabledUsageSnapshot('zcode') : previousState.zcode,
      options.zcodeConfigChanged
    )
  }
}
