import type {
  AntigravityAccountUsage,
  ProviderRateLimits
} from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type {
  AntigravityAccountState,
  AntigravityAccountSummary
} from '../../../../../../shared/agent-accounts/antigravity/antigravity-account-types'

export function agyAccountSearchText(account: AntigravityAccountSummary, fallback: string): string {
  return [account.displayName, account.email, account.subject, fallback, 'agy']
    .filter(Boolean)
    .join(' ')
}

export function agyAccountView(
  state: AntigravityAccountState | null,
  limits?: ProviderRateLimits | null,
  accountUsage?: readonly AntigravityAccountUsage[]
): {
  currentExpiredAt: number | undefined
  launchesUse: string | null
  launchAccount: AntigravityAccountSummary | undefined
  readings: Map<string, ProviderRateLimits>
} {
  // agy normally renews expired tokens on the next run.
  const current = state?.currentAccount
  const currentExpiredAt =
    current?.expiredAt !== undefined &&
    (current.cannotRefresh || state?.agyAdcAuth || state?.chatAgySignedOut)
      ? current.expiredAt
      : undefined
  // A running agy on another saved account wrote its login back; the next launch restores the selection.
  const launchesUse =
    state?.restoresSelectionAtLaunch &&
    state.activeAccountId &&
    state.selectedAccountId !== state.activeAccountId &&
    state.accounts.some((account) => account.id === state.selectedAccountId)
      ? state.selectedAccountId
      : null
  const launchId = launchesUse ?? state?.activeAccountId
  const launchAccount = state?.accounts.find((account) => account.id === launchId)
  const readings = new Map<string, ProviderRateLimits>()
  if (!limits?.usageMetadata?.unverifiableOwner) {
    for (const { accountId, rateLimits } of accountUsage ?? []) {
      const source = rateLimits?.usageMetadata?.account?.id
      if (
        rateLimits &&
        !rateLimits.usageMetadata?.unverifiableOwner &&
        (!source || source === accountId)
      ) {
        readings.set(accountId, rateLimits)
      }
    }
    const liveId = limits?.usageMetadata?.account?.id
    if (liveId && limits) {
      readings.set(liveId, limits)
    }
  }
  return { currentExpiredAt, launchesUse, launchAccount, readings }
}
