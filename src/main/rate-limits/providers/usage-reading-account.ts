import type {
  ProviderRateLimits,
  UsageReadingAccount
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isCodexUsageSignInRequired } from '../../../shared/agent-accounts/codex/codex-auth-errors'

/** Names the account slot on a successful reading of its own login; every result names the attempt. */
export function withUsageReadingAccount(
  limits: ProviderRateLimits,
  readingAccount: UsageReadingAccount | undefined
): ProviderRateLimits {
  if (!readingAccount) {
    return limits
  }
  const authFailureAccount =
    readingAccount.accountId !== null &&
    limits.provider === 'codex' &&
    limits.status === 'error' &&
    isCodexUsageSignInRequired(limits)
      ? { ...readingAccount, accountId: readingAccount.accountId }
      : undefined
  return {
    ...limits,
    usageMetadata: {
      ...limits.usageMetadata,
      attemptedAccount: readingAccount,
      ...(limits.status === 'ok' ? { readingAccount } : {}),
      ...(authFailureAccount ? { authFailureAccount } : {})
    }
  }
}
