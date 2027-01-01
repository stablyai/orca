import type { Translate } from '@/i18n/use-translate'
import { getOptionalEmailAccountPrimaryLabel } from '#shared/agent-accounts/managed-account-display-names'
import type {
  AntigravityAccountUsage,
  InactiveAntigravityRead,
  ProviderRateLimits
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { antigravityUnreadStatusResolver } from '../../../status-bar/accounts/AntigravityUnreadUsage'
import type {
  AntigravityAccountState,
  AntigravityAccountSummary
} from '#shared/agent-accounts/antigravity/antigravity-account-types'

export function agyAccountSearchText(account: AntigravityAccountSummary, fallback: string): string {
  return [account.displayName, account.email, account.subject, fallback, 'agy']
    .filter(Boolean)
    .join(' ')
}

export const agyAddSignInChangesAccount = (state: AntigravityAccountState | null): boolean =>
  Boolean(state?.signedOutAccountIds || state?.currentAccount)

export function agyAccountView(
  state: AntigravityAccountState | null,
  limits?: ProviderRateLimits | null,
  accountUsage?: readonly AntigravityAccountUsage[],
  inactiveReads?: InactiveAntigravityRead[]
): {
  currentExpiredAt: number | undefined
  launchesUse: string | null
  launchAccount: AntigravityAccountSummary | undefined
  readings: Map<string, ProviderRateLimits>
  inUseId: string | null | undefined
  unreadStatus: ReturnType<typeof antigravityUnreadStatusResolver>
} {
  // agy normally renews expired tokens on the next run. A login of its own row says so there.
  const current = state?.signedOutAccountIds ? null : state?.currentAccount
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
  // Where each saved login is kept apart, new chats go to the chosen one, also while it is signed out.
  const inUseId = state?.signedOutAccountIds ? state.selectedAccountId : state?.activeAccountId
  const launchId = launchesUse ?? inUseId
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
  const readStatus = antigravityUnreadStatusResolver(
    limits?.usageMetadata?.unverifiableOwner ? undefined : inactiveReads
  )
  const unreadStatus: typeof readStatus = (id) => {
    if (state?.signedOutAccountIds?.includes(id)) {
      return 'sign-in-hold'
    }
    return id === inUseId ? undefined : readStatus(id)
  }
  return { currentExpiredAt, launchesUse, launchAccount, readings, inUseId, unreadStatus }
}

export function agyCurrentLabel(
  state: AntigravityAccountState | null,
  view: ReturnType<typeof agyAccountView>,
  listFailed: boolean,
  t: Translate
) {
  if (!state) {
    return listFailed
      ? t('accounts.antigravity.loadFailed', "Couldn't load agy accounts")
      : undefined
  }
  if (state.agyAdcAuth) {
    return t('accounts.antigravity.adcTitle', 'gcloud credentials')
  }
  return view.launchAccount
    ? getOptionalEmailAccountPrimaryLabel(
        view.launchAccount,
        t('accounts.antigravity.saved', 'Saved Google account')
      )
    : (state.currentAccount?.email ?? undefined)
}

export function agyExpiredOn(
  at: number | undefined,
  locale: string,
  t: Translate,
  unused = false
): string {
  const date = new Date(at ?? 0).toLocaleDateString(locale)
  return unused
    ? t('accounts.antigravity.expiredUnused', 'Expired {{date}} · not saved', { date })
    : t('accounts.antigravity.expiredOn', 'Expired {{date}}', { date })
}
