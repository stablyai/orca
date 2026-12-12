import {
  isCodexApiKeyRateLimitError,
  isCodexUsageSignInRequired,
  isCodexUsageUnavailable
} from '../../../../../shared/agent-accounts/codex/codex-auth-errors'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isConfirmedSignedOut } from '../usage/usage-roster-row-state'
import type { CodexStatusSwitchTarget } from './status-bar-runtime-targets'
import { isSameUsageSlot } from '../../../../../shared/agent-usage/rate-limits/account-usage-observations'

/** A selection can arrive before its first poll. Never attach the previous login's reading to it. */
export function codexPickerReading(
  target: CodexStatusSwitchTarget,
  current: ProviderRateLimits,
  cached: ProviderRateLimits | null | undefined
): ProviderRateLimits | null | undefined {
  const limits = target.active ? current : cached
  const metadata = limits?.usageMetadata
  const slot = { accountId: target.id, ...target.runtimeTarget }
  const attempted = metadata?.authFailureAccount ?? metadata?.attemptedAccount
  if (limits?.status === 'error' && attempted && !isSameUsageSlot(attempted, slot)) {
    return null
  }
  if (metadata?.readingAccount && !isSameUsageSlot(metadata.readingAccount, slot)) {
    return null
  }
  return limits
}

/** Missing usage, including API-key billing, says nothing about whether the account can run. */
export function codexPickerNeedsSignIn(limits: ProviderRateLimits | null | undefined): boolean {
  if (
    !limits ||
    limits.status !== 'error' ||
    limits.usageMetadata?.apiKeyBilling ||
    isCodexUsageUnavailable(limits) ||
    isCodexApiKeyRateLimitError(limits.error)
  ) {
    return false
  }
  return (
    limits.usageMetadata?.failureKind === 'stale-token' ||
    isCodexUsageSignInRequired(limits) ||
    isConfirmedSignedOut(limits)
  )
}
