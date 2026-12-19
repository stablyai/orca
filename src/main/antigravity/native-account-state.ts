import { orderedAntigravityVault } from './native-account-order'
import type { AntigravityAccountState } from '../../shared/agent-accounts/antigravity/antigravity-account-types'
import {
  parseAntigravityNativeCredential,
  readAgyCredentialEmail,
  resolveAntigravityLoginEmail,
  resolveStoredAntigravityEmail,
  type AntigravityNativeCredential
} from './native-credential-codec'
import { antigravityOAuthGrant } from './native-account-usage-schema'
import type { AntigravityLoginView } from './native-account-login-view'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault,
  StoredAntigravityAccount,
  VerifiedAntigravityLogin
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

export function verifiedAntigravityLogin(
  fingerprint: string,
  createdAt: string | undefined,
  view: AntigravityLoginView
): VerifiedAntigravityLogin {
  return { fingerprint, ...(createdAt ? { createdAt } : {}), ...view }
}

export function sameVerifiedLogin(
  a: VerifiedAntigravityLogin | undefined,
  b: VerifiedAntigravityLogin
): boolean {
  return (
    a?.fingerprint === b.fingerprint &&
    a.createdAt === b.createdAt &&
    a.email === b.email &&
    a.subject === b.subject &&
    a.authMethod === b.authMethod &&
    a.accountId === b.accountId &&
    a.oauthGrant === b.oauthGrant &&
    a.expiresAt === b.expiresAt &&
    a.cannotRefresh === b.cannotRefresh &&
    a.expiryRead === b.expiryRead
  )
}

export type AntigravityLoginMatcher = (
  account: StoredAntigravityAccount,
  current: AntigravityNativeCredential,
  accounts?: readonly StoredAntigravityAccount[]
) => boolean

function antigravityStrongLoginMatches(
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

/** Whether `current` is `account`'s login, refreshed or not. */
export function antigravityLoginMatches(
  account: StoredAntigravityAccount,
  current: AntigravityNativeCredential,
  parseCredential = parseAntigravityNativeCredential,
  accounts?: readonly StoredAntigravityAccount[]
): boolean {
  if (antigravityStrongLoginMatches(account, current, parseCredential)) {
    return true
  }
  if (current.identity && account.subject) {
    return false
  }
  if (accounts?.some((other) => antigravityStrongLoginMatches(other, current, parseCredential))) {
    return false
  }
  const currentEmail = current.identity
    ? current.identity.email
    : readAgyCredentialEmail(current.contents)
  const accountEmail = resolveStoredAntigravityEmail(account)
  return Boolean(
    currentEmail &&
    accountEmail &&
    account.authMethod === current.authMethod &&
    accountEmail.toLowerCase() === currentEmail.toLowerCase()
  )
}

/** Keeps the saved copy of the account agy holds current with agy's refreshed login; true when it
 *  changed. */
export function refreshSavedAntigravityLogin(
  vault: AntigravityAccountVault,
  current: AntigravityNativeCredential,
  matches: (account: StoredAntigravityAccount) => boolean,
  now: number
): boolean {
  const matched = vault.accounts.filter(matches)
  const subject = current.identity?.subject ?? null
  const account =
    matched.length === 1
      ? matched[0]
      : subject !== null
        ? matched.find((entry) => entry.subject === null)
        : undefined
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

/** agy refreshed its token in place: the keychain item kept its `cdat`, so it still holds the
 *  login last read, though not that read's token expiry or grant. Orca's own writes and sign-ins
 *  `forget` first; a terminal `agy` sign-in to another account also keeps `cdat`, and is named
 *  as the previous login until agy's login is read again (#60744). */
export function refreshedInPlaceLogin(
  cached: VerifiedAntigravityLogin | undefined,
  createdAt: string | undefined,
  signInHoldsLogin: boolean
): AntigravityLoginView | null {
  // A login with no refresh token can't be refreshed, so its rewrite is another login.
  if (!createdAt || cached?.createdAt !== createdAt || cached.cannotRefresh || signInHoldsLogin) {
    return null
  }
  const {
    fingerprint: _fingerprint,
    createdAt: _createdAt,
    expiresAt: _expiresAt,
    oauthGrant: _oauthGrant,
    ...login
  } = cached
  return login
}

/** Which account `current` is, as far as the saved ones tell. */
export function antigravityLoginView(
  vault: AntigravityAccountVault,
  current: AntigravityNativeCredential,
  matches: (
    account: StoredAntigravityAccount,
    current: AntigravityNativeCredential,
    accounts?: readonly StoredAntigravityAccount[]
  ) => boolean,
  accountSwitchingEnabled: boolean
): AntigravityLoginView {
  const matched = vault.accounts.filter((entry) => matches(entry, current, vault.accounts))
  const active =
    matched.length === 1
      ? matched[0]
      : current.identity?.subject
        ? matched.find((entry) => entry.subject === current.identity?.subject)
        : undefined
  return {
    email: resolveAntigravityLoginEmail(current, active),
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

export async function backfillVerifiedCreatedAt(
  store: AntigravityAccountStore,
  withVaultWrite: <T>(operation: () => Promise<T>) => Promise<T>,
  exactCached: VerifiedAntigravityLogin,
  fingerprint: string,
  createdAt: string,
  stillCurrent: () => boolean
): Promise<void> {
  await withVaultWrite(async () => {
    if (!stillCurrent()) {
      return
    }
    const latest = await store.read()
    if (latest.verifiedLogin?.fingerprint === fingerprint && !latest.verifiedLogin.createdAt) {
      latest.verifiedLogin = { ...latest.verifiedLogin, createdAt }
      await store.write(latest)
      exactCached.createdAt = createdAt
    }
  }).catch(() => undefined)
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

export async function removeAntigravityVaultAccount(
  store: AntigravityAccountStore,
  id: string
): Promise<AntigravityAccountVault> {
  const latest = await store.read()
  latest.accounts = latest.accounts.filter((entry) => entry.id !== id)
  latest.selectedAccountId = latest.selectedAccountId === id ? null : latest.selectedAccountId
  await store.write(latest)
  return latest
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
    const {
      credentials: _credentials,
      usage: _usage,
      signedOutAt: _signedOutAt,
      ...summary
    } = account
    return {
      ...summary,
      email: resolveStoredAntigravityEmail(account)
    }
  })
  const activeAccount = known?.accountId
    ? accounts.find((entry) => entry.id === known.accountId)
    : undefined
  const activeStoredAccount = known?.accountId
    ? vault.accounts.find((entry) => entry.id === known.accountId)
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
              email:
                known.email ??
                (known.subject !== null ? activeStoredAccount?.email : activeAccount?.email) ??
                null,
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
