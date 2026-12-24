import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { hasOpenCodeGoConfiguredCredential } from './provider-usage-gate'
import type { OpenCodeGoResolvedConfig } from './service-types'

/** A Go credential set up in Orca that failed shows its error, never OpenCode spend. */
export function applyOpenCodeGoApiKeyErrorFallback(
  result: PromiseSettledResult<ProviderRateLimits>,
  opencodeSkipped: boolean,
  config: OpenCodeGoResolvedConfig
): void {
  if (
    opencodeSkipped ||
    result.status !== 'fulfilled' ||
    !hasOpenCodeGoConfiguredCredential(config)
  ) {
    return
  }
  const { apiKeyBilling: _dropped, ...usageMetadata } = result.value.usageMetadata ?? {}
  result.value = {
    ...result.value,
    usageMetadata,
    ...(config.apiKeyError && result.value.status === 'unavailable'
      ? { error: config.apiKeyError, status: 'error' as const }
      : {})
  }
}
