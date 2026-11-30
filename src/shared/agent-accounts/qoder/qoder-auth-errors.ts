import type { ProviderRateLimits } from '../../agent-usage/rate-limits/rate-limit-types'

export const QODER_PENDING_LOGIN_URL_CHANGED_CHANNEL = 'qoderAccounts:pendingLoginUrlChanged'
export const QODER_LOGIN_CANCELLED_MESSAGE = 'Qoder login was cancelled.'

export function isQoderUsageSignInRequired(limits: ProviderRateLimits | null | undefined): boolean {
  if (!limits || limits.provider !== 'qoder') {
    return false
  }
  const failureKind = limits.usageMetadata?.failureKind
  return failureKind === 'missing-credentials' || failureKind === 'stale-token'
}
