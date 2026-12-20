import type { Translate } from '@/i18n/use-translate'
import { getOptionalEmailAccountPrimaryLabel } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import type {
  AntigravityAccountUsage,
  InactiveAntigravityRead,
  ProviderRateLimits
} from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { antigravityUnreadStatusResolver } from '../../../status-bar/accounts/AntigravityUnreadUsage'
import type {
  AntigravityAccountState,
  AntigravityAccountSummary
} from '../../../../../../shared/agent-accounts/antigravity/antigravity-account-types'

export function agyDescription(t: Translate, windowsHost: boolean, chats: boolean): string {
  return windowsHost
    ? t(
        'accounts.antigravity.descriptionWindows',
        'Chats and agy share Google accounts. Switching changes the host’s default agy login. Chats can also use a Gemini API key or gcloud.'
      )
    : chats
      ? t(
          'accounts.antigravity.description',
          'Chats and agy share Google accounts. Chats can also use a Gemini API key or gcloud.'
        )
      : t(
          'accounts.antigravity.terminalDescription',
          "Uses agy's own saved accounts. Switching applies to new agy sessions."
        )
}

export function agyAccountSearchText(account: AntigravityAccountSummary, fallback: string): string {
  return [account.displayName, account.email, account.subject, fallback, 'agy']
    .filter(Boolean)
    .join(' ')
}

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
  /** The live reading when it is stamped for the unsaved current agy login. */
  currentReading: ProviderRateLimits | undefined
  /** The reading the collapsed section header summarizes. */
  headerLimits: ProviderRateLimits | undefined
  unreadStatus: ReturnType<typeof antigravityUnreadStatusResolver>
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
  // The unsaved current login has no saved id to key a reading by, so a reading stamped with a
  // null id belongs to it only when its stamp carries the exact email agy reports now; a login
  // change, sign-out, or unresolvable email leaves identity unverified, and the reading must not show.
  const stampedEmail = limits?.usageMetadata?.account?.email?.trim().toLowerCase()
  const loginEmail = state?.currentAccount?.email?.trim().toLowerCase()
  const currentReading =
    limits &&
    limits.usageMetadata?.account?.id === null &&
    stampedEmail &&
    stampedEmail === loginEmail &&
    !limits.usageMetadata?.unverifiableOwner &&
    !limits.usageMetadata?.chatBilledMethod &&
    state?.currentAccount &&
    !state.currentAccount.unread &&
    !state.activeAccountId &&
    !state.agyAdcAuth &&
    currentExpiredAt === undefined
      ? limits
      : undefined
  const unreadStatus = antigravityUnreadStatusResolver(
    limits?.usageMetadata?.unverifiableOwner ? undefined : inactiveReads
  )
  const headerLimits =
    launchAccount && !state?.agyAdcAuth && (launchesUse || currentExpiredAt === undefined)
      ? readings.get(launchAccount.id)
      : currentReading
  return {
    currentExpiredAt,
    launchesUse,
    launchAccount,
    readings,
    currentReading,
    headerLimits,
    unreadStatus
  }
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
  if (!view.launchesUse && view.currentExpiredAt !== undefined) {
    return t('accounts.antigravity.expired', 'Expired')
  }
  return view.launchAccount
    ? getOptionalEmailAccountPrimaryLabel(
        view.launchAccount,
        t('accounts.antigravity.saved', 'Saved Google account')
      )
    : (state.currentAccount?.email ?? undefined)
}
