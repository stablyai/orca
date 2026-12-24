import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { hasUsageData } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import type { UsageProviderSettings } from './status-bar-provider-visibility'

/** A Nexus error before any verified account is not setup evidence (e.g. an unrelated `nexus` binary). */
export function isUnverifiedNexusError(provider: ProviderRateLimits): boolean {
  return (
    provider.provider === 'fireworks-nexus' &&
    provider.status === 'error' &&
    provider.usageMetadata?.authProvenance === 'unverified'
  )
}

/** Nexus visibility: a verified account keeps transient errors; unverified errors need prior setup. */
export function isNexusVisibleForSettings(
  provider: ProviderRateLimits | null | undefined,
  settings: Partial<UsageProviderSettings> | null | undefined
): boolean {
  if (!provider || provider.status === 'unavailable') {
    return false
  }
  if (provider.status === 'fetching' && !hasUsageData(provider)) {
    return false
  }
  return !isUnverifiedNexusError(provider) || settings?.fireworksNexusConfigured === true
}
