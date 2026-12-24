import type {
  AttributedProviderUsage,
  ProviderRateLimits,
  RuntimeTargetUsageProvider,
  TargetUsageReadProvider
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'

export type ProviderRead = { reading: ProviderRateLimits | null; readingAccountId?: string | null }

type AccountSelection = Record<RuntimeTargetUsageProvider, string | null>

/** Names the account a settled read belongs to; undefined when a mid-read switch leaves it unproven. */
export function attributeTargetUsage(
  provider: TargetUsageReadProvider,
  { reading, readingAccountId }: ProviderRead,
  selection: { before: AccountSelection; after: AccountSelection },
  policy: { automaticUsageOff: boolean; claudeOAuthUsageEnabled: boolean }
): AttributedProviderUsage | undefined {
  // Why: the resolver's own account wins; otherwise only an unchanged selection proves whose reading it is.
  const accountId =
    readingAccountId !== undefined
      ? readingAccountId
      : provider === 'copilot'
        ? null
        : selection.before[provider] === selection.after[provider]
          ? selection.after[provider]
          : undefined
  if (accountId === undefined) {
    return undefined
  }
  // Why here: OAuth usage may have been turned off while a sibling provider was still reading.
  if (provider === 'claude' && !policy.claudeOAuthUsageEnabled) {
    return { accountId, reading: null }
  }
  return { accountId, reading, ...(policy.automaticUsageOff ? { automaticUsageOff: true } : {}) }
}
