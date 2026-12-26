import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeUsageProxySettings } from '../../providers/claude/claude-settings-proxy'
import type { CredentialWatchedProvider } from '../credential-change-fingerprint'
import { providerDisabledUsageSnapshot } from '../disabled-usage-snapshot'
import type { ProviderUsageGate } from '../provider-usage-gate'
import type {
  ActiveRateLimitProvider,
  GatedUsageProvider,
  InternalRateLimitState
} from '../service-types'

/** What the service core offers its provider siblings; each picks only the members it uses. */
export type SiblingProviderHost = {
  readonly providerUsageGate: ProviderUsageGate
  readonly lastActiveFailureRetryAtByProvider: Record<ActiveRateLimitProvider, number>
  currentState: () => InternalRateLimitState
  updateState: (next: InternalRateLimitState) => void
  networkProxySettings: () => ClaudeUsageProxySettings | undefined
  isProviderUsageEnabled: (provider: GatedUsageProvider) => boolean
  providerUsageAbortSignal: (provider: GatedUsageProvider) => AbortSignal
  withFetchingStatus: (
    current: ProviderRateLimits | null,
    provider: ActiveRateLimitProvider
  ) => ProviderRateLimits
  applyStalePolicy: (
    fresh: ProviderRateLimits,
    previous: ProviderRateLimits | null
  ) => ProviderRateLimits
  trackActiveFailureStreak: (provider: ActiveRateLimitProvider, fresh: ProviderRateLimits) => void
  trackWatchedProviderSettlement: (
    provider: CredentialWatchedProvider,
    reading: ProviderRateLimits
  ) => void
  watchHostCredential: (
    provider: CredentialWatchedProvider,
    runtime: 'host' | 'wsl',
    homeOrConfigDir: string | null | undefined,
    signal?: AbortSignal
  ) => Promise<void>
}

/** Clears a slot whose credentials changed, before a read under the old ones can return. */
export function pendingOrDisabledSnapshot(
  host: Pick<SiblingProviderHost, 'isProviderUsageEnabled' | 'withFetchingStatus'>,
  provider: 'opencode-go' | 'minimax' | 'zcode' | 'deepseek' | 'ollama'
): ProviderRateLimits {
  return host.isProviderUsageEnabled(provider)
    ? host.withFetchingStatus(null, provider)
    : providerDisabledUsageSnapshot(provider)
}
