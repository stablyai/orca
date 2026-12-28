import type { ProviderRateLimits } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isCodexUsageSignInRequired } from '../../../../../../shared/agent-accounts/codex/codex-auth-errors'
import { isConfirmedSignedOut } from '../../../status-bar/usage/usage-roster-row-state'

export function codexAccountSignInState({
  needsReauthentication,
  usage,
  lastAuthenticatedAt
}: {
  needsReauthentication: boolean
  usage: ProviderRateLimits | null
  lastAuthenticatedAt: number
}): {
  signedOut: boolean
  needsSignIn: boolean
  canSelect: boolean
  /** Usage to show; null while the account needs signing in. */
  reading: ProviderRateLimits | null
  /** The latest reading or failure, kept while the account needs signing in. */
  observedReading: ProviderRateLimits | null
} {
  // An inactive account can keep its pre-login result until the next usage check.
  const predatesSignIn = usage?.status === 'unavailable' && usage.updatedAt < lastAuthenticatedAt
  const current = needsReauthentication || predatesSignIn ? null : usage
  const signedOut =
    current?.status === 'unavailable' &&
    !current.usageMetadata?.unverifiableOwner &&
    !current.usageMetadata?.ownerNotSetUp &&
    isConfirmedSignedOut(current)
  const needsSignIn =
    needsReauthentication ||
    signedOut ||
    (current?.status === 'error' && isCodexUsageSignInRequired(current))
  return {
    signedOut,
    needsSignIn,
    canSelect: !needsSignIn || current?.usageMetadata?.failureKind === 'stale-token',
    reading: needsSignIn ? null : current,
    observedReading: predatesSignIn ? null : usage
  }
}
