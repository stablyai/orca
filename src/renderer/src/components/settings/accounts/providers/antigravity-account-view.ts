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
) {
  const isolated = Boolean(state?.profileAccounts || state?.readOnlySystemDefault)
  // agy normally renews expired tokens on the next run.
  const current = state?.currentAccount
  const currentExpiredAt =
    !isolated &&
    current?.expiredAt !== undefined &&
    (current.cannotRefresh || state?.agyAdcAuth || state?.chatAgySignedOut)
      ? current.expiredAt
      : undefined
  // A running agy on another saved account wrote its login back; the next launch restores the selection.
  const launchesUse =
    !isolated &&
    state?.restoresSelectionAtLaunch &&
    state.activeAccountId &&
    state.selectedAccountId !== state.activeAccountId &&
    state.accounts.some((account) => account.id === state.selectedAccountId)
      ? state.selectedAccountId
      : null
  const launchId = state?.profileAccounts
    ? state.selectedAccountId
    : (launchesUse ?? state?.activeAccountId)
  const launchAccount = state?.accounts.find((a) => a.id === launchId)
  const reauthIds = new Set(
    state?.profileAccounts ? state.accounts.filter((a) => a.needsReauth).map((a) => a.id) : []
  )
  const readings = new Map<string, ProviderRateLimits>()
  if (!limits?.usageMetadata?.unverifiableOwner) {
    for (const { accountId, rateLimits } of accountUsage ?? []) {
      const source = rateLimits?.usageMetadata?.account?.id
      if (
        !reauthIds.has(accountId) &&
        rateLimits &&
        !rateLimits.usageMetadata?.unverifiableOwner &&
        (!source || source === accountId)
      ) {
        readings.set(accountId, rateLimits)
      }
    }
    const liveId = limits?.usageMetadata?.account?.id
    if (liveId && limits && !reauthIds.has(liveId)) {
      readings.set(liveId, limits)
    }
  }
  const sysActive = isolated && state?.selectedAccountId === null
  const sysMeta = limits?.usageMetadata
  const systemLimits =
    sysActive && limits && !sysMeta?.unverifiableOwner && (sysMeta?.account?.id ?? null) === null
      ? limits
      : undefined
  const systemDefaultEmail = sysActive
    ? (state?.currentAccount?.email ??
      (sysMeta?.account?.id === null ? sysMeta.account.email : null))
    : null
  const unreadStatus = antigravityUnreadStatusResolver(
    sysMeta?.unverifiableOwner ? undefined : inactiveReads
  )
  return {
    currentExpiredAt,
    launchesUse,
    launchAccount,
    systemLimits,
    systemDefaultEmail,
    readings,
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
  if ((state.profileAccounts || state.readOnlySystemDefault) && state.selectedAccountId === null) {
    return t('auto.components.settings.AccountsPane.f2a265f8c7', 'System default')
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

export const antigravitySectionDescription = (
  t: Translate,
  windowsHost: boolean,
  chats: boolean,
  profileMode: boolean,
  readOnly: boolean
): string =>
  readOnly
    ? t(
        'accounts.antigravity.wslReadOnlyDescription',
        'Uses the default Antigravity login in this WSL distro.'
      )
    : windowsHost && !profileMode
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

export function agyHeaderLimits(
  state: AntigravityAccountState | null,
  view: ReturnType<typeof agyAccountView>,
  expired: boolean
): ProviderRateLimits | undefined {
  if (!state || state.agyAdcAuth) {
    return undefined
  }
  const isolated = state.profileAccounts || state.readOnlySystemDefault
  if (isolated && state.selectedAccountId === null) {
    return view.systemLimits
  }
  const valid = view.launchAccount && (isolated ? !view.launchAccount.needsReauth : !expired)
  return valid ? view.readings.get(view.launchAccount!.id) : undefined
}
