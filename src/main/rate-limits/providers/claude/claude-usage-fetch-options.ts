import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import type { ClaudeRuntimeAuthPreparation } from '../../../claude-accounts/runtime-auth/runtime-auth-types'
import type { ClaudeUsageAdmissionOutcome } from './claude-usage-holds'

export type ClaudeRateLimitFetchOptions = {
  authPreparation?: ClaudeRuntimeAuthPreparation
  allowPtyFallback?: boolean
  allowUsagePanelSupplement?: boolean
  networkProxySettings?: NetworkProxySettings
  includeResetGrants?: boolean
  explicit?: boolean
  requestedAt?: number
  previousReading?: ProviderRateLimits | null
  paceBeforeDispatch?: (signal: AbortSignal) => Promise<boolean>
  shouldCancelBeforeSend?: () => boolean
  /** Read-only stop check for background requests (the profile lookup); unlike shouldCancelBeforeSend it must not change the caller's state. */
  shouldSkipBackgroundSend?: () => boolean
  onAdmissionOutcome?: (outcome: ClaudeUsageAdmissionOutcome, retryAtMs?: number) => void
  onFreshDenial?: (retryAtMs?: number) => void
  signal?: AbortSignal
}

export type ClaudeManagedAccountUsageOptions = {
  allowUsagePanelSupplement?: boolean
  networkProxySettings?: NetworkProxySettings
  /** One cycle's reads by login home, so accounts sharing a login are read once. */
  readsByHome?: Map<string, Promise<ProviderRateLimits>>
  requestedAt?: number
  paceBeforeDispatch?: (signal: AbortSignal) => Promise<boolean>
  shouldCancelBeforeSend?: () => boolean
  /** Read-only stop check for background requests (the profile lookup); unlike shouldCancelBeforeSend it must not change the caller's state. */
  shouldSkipBackgroundSend?: () => boolean
  onAdmissionOutcome?: (outcome: ClaudeUsageAdmissionOutcome, retryAtMs?: number) => void
  onFreshDenial?: (retryAtMs?: number) => void
  signal?: AbortSignal
}
