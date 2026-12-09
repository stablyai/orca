import { orderedAntigravityVault } from './native-account-order'
import type { AntigravityAccountState } from '../../shared/agent-accounts/antigravity/antigravity-account-types'
import {
  parseAntigravityNativeCredential,
  readAgyCredentialEmail,
  type AntigravityNativeCredential
} from './native-credential-codec'
import { antigravityOAuthGrant } from './native-account-usage-schema'
import type { AntigravityLoginView } from './native-account-login-view'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault,
  StoredAntigravityAccount
} from './native-account-store'

/** A launch's restore failed. `holder`: the saved account agy's login holds, by evidence that is
 *  fresh and raised no dialog; null when there is none. */
export class AntigravityLaunchRestoreError extends Error {
  readonly holder: string | null
  constructor(cause: unknown, holder: string | null) {
    super(cause instanceof Error ? cause.message : String(cause), { cause })
    this.name = 'AntigravityLaunchRestoreError'
    this.holder = holder
  }
}

/** Whether `current` is `account`'s login, refreshed or not. */
export function antigravityLoginMatches(
  account: StoredAntigravityAccount,
  current: AntigravityNativeCredential,
  parseCredential = parseAntigravityNativeCredential
): boolean {
  if (current.identity && account.subject) {
    return account.subject === current.identity.subject && account.authMethod === current.authMethod
  }
  // agy's token refresh stores no id_token but keeps the grant's refresh token.
  if (
    current.refreshToken &&
    account.authMethod === current.authMethod &&
    parseCredential(account.credentials).refreshToken === current.refreshToken
  ) {
    return true
  }
  return account.credentials === current.contents
}

/** Keeps the saved copy of the account agy holds current with agy's refreshed login; true when it
 *  changed. */
export function refreshSavedAntigravityLogin(
  vault: AntigravityAccountVault,
  current: AntigravityNativeCredential,
  matches: (account: StoredAntigravityAccount) => boolean,
  now: number
): boolean {
  const account = vault.accounts.find(matches)
  const subject = current.identity?.subject ?? null
  // An unchanged login still names a saved account Google hadn't named when it was saved.
  const named = account?.subject === null && subject !== null
  if (!account || (account.credentials === current.contents && !named)) {
    return false
  }
  const owner = named
    ? vault.accounts.find(
        (other) => other.subject === subject && other.authMethod === account.authMethod
      )
    : undefined
  if (owner) {
    // The same Google account saved twice, once before Google named it: one row keeps agy's login.
    owner.credentials = current.contents
    owner.email = current.identity?.email ?? owner.email
    owner.updatedAt = now
    owner.usage ??= account.usage
    owner.displayName ??= account.displayName
    vault.accounts = vault.accounts.filter((entry) => entry !== account)
    if (vault.selectedAccountId === account.id) {
      vault.selectedAccountId = owner.id
    }
    if (vault.verifiedLogin?.accountId === account.id) {
      vault.verifiedLogin = { ...vault.verifiedLogin, accountId: owner.id }
    }
    return true
  }
  account.credentials = current.contents
  account.email = current.identity?.email ?? account.email
  account.subject ??= subject
  account.updatedAt = now
  return true
}

/** Which account `current` is, as far as the saved ones tell. */
export function antigravityLoginView(
  vault: AntigravityAccountVault,
  current: AntigravityNativeCredential,
  matches: (account: StoredAntigravityAccount, current: AntigravityNativeCredential) => boolean,
  accountSwitchingEnabled: boolean
): AntigravityLoginView {
  const active = vault.accounts.find((entry) => matches(entry, current))
  return {
    email: current.identity
      ? (current.identity.email ?? readAgyCredentialEmail(current.contents))
      : (active?.email ?? readAgyCredentialEmail(current.contents)),
    subject: current.identity?.subject ?? active?.subject ?? null,
    authMethod: current.authMethod,
    accountId: active?.id ?? null,
    oauthGrant: accountSwitchingEnabled ? antigravityOAuthGrant(current) : undefined,
    ...(current.accessTokenExpiresAt === null ? {} : { expiresAt: current.accessTokenExpiresAt }),
    ...(current.refreshToken ? {} : { cannotRefresh: true as const }),
    expiryRead: true
  }
}

export function resolveCachedLoginAccount(
  vault: AntigravityAccountVault,
  cached: AntigravityLoginView | null
): AntigravityLoginView | null {
  const saved =
    cached?.subject &&
    vault.accounts.find(
      (entry) => entry.subject === cached.subject && entry.authMethod === cached.authMethod
    )
  return cached && saved && !cached.accountId ? { ...cached, accountId: saved.id } : cached
}

export async function readAntigravityVaultSelection(
  store: AntigravityAccountStore,
  accountSwitchingEnabled: () => boolean
): Promise<{ selectedAccountId: string | null; accountIds: string[] }> {
  const { selectedAccountId, accounts } = orderedAntigravityVault(
    await store.read(),
    accountSwitchingEnabled()
  )
  return { selectedAccountId, accountIds: accounts.map(({ id }) => id) }
}

/** `unread`: agy is signed in, but which account isn't known without reading its login. */
export function antigravityAccountState(
  vault: AntigravityAccountVault,
  login: AntigravityLoginView | 'unread' | null,
  restoresSelectionAtLaunch: boolean,
  now: number
): AntigravityAccountState {
  const known = login === 'unread' ? null : login
  const accounts = vault.accounts.map((account) => {
    const { credentials, usage: _usage, signedOutAt: _signedOutAt, ...summary } = account
    return {
      ...summary,
      email: summary.email ?? readAgyCredentialEmail(credentials)
    }
  })
  const activeAccount = known?.accountId
    ? accounts.find((entry) => entry.id === known.accountId)
    : undefined
  const activeAccountId = activeAccount?.id ?? null
  return {
    accounts,
    activeAccountId,
    selectedAccountId: vault.selectedAccountId,
    ...(restoresSelectionAtLaunch ? { restoresSelectionAtLaunch: true as const } : {}),
    currentAccount:
      login === 'unread'
        ? { email: null, subject: null, authMethod: '', identityKnown: false, unread: true }
        : known
          ? {
              email: known.email ?? activeAccount?.email ?? null,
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
