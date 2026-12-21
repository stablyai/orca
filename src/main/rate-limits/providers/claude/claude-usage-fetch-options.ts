import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import type { ClaudeRuntimeAuthPreparation } from '../../../claude-accounts/runtime-auth/runtime-auth-types'
import type { ClaudeUsageAdmissionOutcome } from './claude-usage-holds'

/** A hash of the token the usage server rejected, never the token itself. */
export type ClaudeRejectedToken = { fingerprint: string; error: unknown; rejectedAt: number }

export type ClaudeRateLimitFetchOptions = {
  authPreparation?: ClaudeRuntimeAuthPreparation
  allowPtyFallback?: boolean
  allowUsagePanelSupplement?: boolean
  networkProxySettings?: NetworkProxySettings
  rejectedTokensByHome?: Map<string, ClaudeRejectedToken>
  ignoreRejectedTokenHold?: boolean
  includeResetGrants?: boolean
  explicit?: boolean
  requestedAt?: number
  previousReading?: ProviderRateLimits | null
  onAdmissionOutcome?: (outcome: ClaudeUsageAdmissionOutcome) => void
  signal?: AbortSignal
}

export type ClaudeManagedAccountUsageOptions = {
  allowUsagePanelSupplement?: boolean
  networkProxySettings?: NetworkProxySettings
  /** One cycle's reads by login home, so accounts sharing a login are read once. */
  readsByHome?: Map<string, Promise<ProviderRateLimits>>
  rejectedTokensByHome?: Map<string, ClaudeRejectedToken>
  ignoreRejectedTokenHold?: boolean
  requestedAt?: number
  onAdmissionOutcome?: (outcome: ClaudeUsageAdmissionOutcome) => void
  signal?: AbortSignal
}
