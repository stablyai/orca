import type {
  AntigravityAccountState,
  AntigravityAccountSummary
} from '../../shared/agent-accounts/antigravity/antigravity-account-types'
import {
  normalizeAntigravityProxyUrl,
  redactAntigravityProxyUrl
} from '../../shared/agent-accounts/antigravity/antigravity-account-proxy'
import type {
  AntigravityAccountVault,
  StoredAntigravityAccount,
  VerifiedAntigravityLogin
} from './native-account-store'

export type AntigravityLoginView = Omit<VerifiedAntigravityLogin, 'fingerprint'>

/** Projects a stored account's proxy fields into redacted summary metadata (never plaintext credentials). */
export function projectAntigravityAccountProxySummary(
  account: Pick<StoredAntigravityAccount, 'proxyUrl' | 'proxyBypassRules' | 'proxyInvalid'>
): Pick<
  AntigravityAccountSummary,
  'proxyDisplay' | 'proxyHasCredentials' | 'proxyBypassRules' | 'proxyInvalid'
> {
  if (account.proxyInvalid) {
    return { proxyInvalid: true }
  }
  if (!account.proxyUrl) {
    return {}
  }
  const normalized = normalizeAntigravityProxyUrl(account.proxyUrl)
  if (!normalized.ok || !normalized.value) {
    return { proxyInvalid: true }
  }
  return {
    proxyDisplay: redactAntigravityProxyUrl(normalized.value),
    ...(normalized.hasCredentials ? { proxyHasCredentials: true as const } : {}),
    ...(account.proxyBypassRules ? { proxyBypassRules: account.proxyBypassRules } : {})
  }
}

/** `unread`: agy is signed in, but which account isn't known without reading its login. */
export function antigravityAccountState(
  vault: AntigravityAccountVault,
  login: AntigravityLoginView | 'unread' | null,
  restoresSelectionAtLaunch: boolean,
  now: number
): AntigravityAccountState {
  const known = login === 'unread' ? null : login
  const activeAccountId =
    known?.accountId && vault.accounts.some((entry) => entry.id === known.accountId)
      ? known.accountId
      : null
  return {
    accounts: vault.accounts.map((account) => {
      const {
        credentials: _credentials,
        usage: _usage,
        proxyUrl: _proxyUrl,
        proxyBypassRules: _proxyBypassRules,
        proxyInvalid: _proxyInvalid,
        proxyDisplay: _proxyDisplay,
        proxyHasCredentials: _proxyHasCredentials,
        ...summary
      } = account
      return {
        ...summary,
        ...projectAntigravityAccountProxySummary(account)
      }
    }),
    activeAccountId,
    selectedAccountId: vault.selectedAccountId,
    ...(restoresSelectionAtLaunch ? { restoresSelectionAtLaunch: true as const } : {}),
    currentAccount:
      login === 'unread'
        ? { email: null, subject: null, authMethod: '', identityKnown: false, unread: true }
        : known
          ? {
              email: known.email,
              subject: known.subject,
              authMethod: known.authMethod,
              identityKnown: known.subject !== null,
              ...(known.expiresAt === undefined
                ? {}
                : known.expiresAt <= now
                  ? { expiredAt: known.expiresAt }
                  : { expiresIn: known.expiresAt - now }),
              ...(known.expiresAt !== undefined && known.cannotRefresh
                ? { cannotRefresh: true as const }
                : {})
            }
          : null
  }
}
