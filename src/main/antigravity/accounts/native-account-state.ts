import { orderedAntigravityVault } from './native-account-order'
import type {
  AntigravityAccountState,
  AntigravityAccountSummary
} from '#shared/agent-accounts/antigravity/antigravity-account-types'
import { errorMessage } from '#shared/errors/error-message'
import {
  parseAntigravityNativeCredential,
  resolveAntigravityLoginEmail,
  resolveStoredAntigravityEmail,
  type AntigravityNativeCredential
} from '../credentials/native-credential-codec'
import type { AntigravityLoginResolver } from './native-account-match'
export { resolveAntigravityLogin, type AntigravityLoginResolver } from './native-account-match'
import { rememberRemovedLogin } from './native-account-removed-logins'
import { antigravityOAuthGrant } from './native-account-usage-schema'
import type { AntigravityLoginView } from './native-account-login-view'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault,
  VerifiedAntigravityLogin
} from './native-account-store'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'

/** A launch's restore failed. `holder`: the saved account agy's login holds, by evidence that is
 *  fresh and raised no dialog; null when there is none. */
export class AntigravityLaunchRestoreError extends Error {
  readonly holder: string | null
  constructor(cause: unknown, holder: string | null) {
    super(errorMessage(cause), { cause })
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

/** Keeps the saved copy of the account agy holds current with agy's refreshed login; true when it
 *  changed. Accepts a unique match (including unambiguous email-only) and unnamed-to-named merges,
 *  never an ambiguous email-only match. */
export function refreshSavedAntigravityLogin(
  vault: AntigravityAccountVault,
  current: AntigravityNativeCredential,
  resolveLogin: AntigravityLoginResolver,
  now: number
): boolean {
  const resolved = resolveLogin(vault.accounts, current)
  const subject = current.identity?.subject ?? null
  const account =
    resolved.status === 'match'
      ? resolved.account
      : resolved.status === 'ambiguous' && resolved.strong && subject !== null
        ? resolved.matches.find((entry) => entry.subject === null)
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
  resolveLogin: AntigravityLoginResolver,
  accountSwitchingEnabled: boolean
): AntigravityLoginView {
  const resolved = resolveLogin(vault.accounts, current)
  const active =
    resolved.status === 'match'
      ? resolved.account
      : resolved.status === 'ambiguous' && resolved.strong && current.identity?.subject
        ? resolved.matches.find((entry) => entry.subject === current.identity?.subject)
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

export function assertRemovable(
  initial: AntigravityAccountVault,
  id: string,
  current: AntigravityNativeCredential | null,
  resolveLogin: AntigravityLoginResolver
) {
  const account = initial.accounts.find((entry) => entry.id === id)
  if (!account) {
    throw new Error('Antigravity account was not found.')
  }
  if (current) {
    const resolved = resolveLogin(initial.accounts, current)
    // Removing a candidate must never make a shared email prove ownership of another login.
    if (
      (resolved.status === 'ambiguous' && resolved.matches.some((entry) => entry.id === id)) ||
      (resolved.status === 'match' &&
        resolved.account.id === id &&
        resolveLogin(
          initial.accounts.filter((entry) => entry.id !== id),
          current
        ).status !== 'none')
    ) {
      throw new Error(
        'Switch agy to another account before removing a login with multiple matches.'
      )
    }
  }
  return account
}

export async function removeAntigravityVaultAccount(
  store: AntigravityAccountStore,
  id: string,
  parseCredential = parseAntigravityNativeCredential,
  removeProfile?: (accounts: AntigravityAccountVault['accounts']) => Promise<void>
): Promise<AntigravityAccountVault> {
  const latest = await store.read()
  const removed = latest.accounts.find((entry) => entry.id === id)
  if (removed) {
    rememberRemovedLogin(latest, parseCredential(removed.credentials))
    if (removeProfile) {
      await removeProfile(latest.accounts)
    }
  } else if (removeProfile) {
    throw new Error('Antigravity account was not found.')
  }
  latest.accounts = latest.accounts.filter((entry) => entry.id !== id)
  latest.selectedAccountId = latest.selectedAccountId === id ? null : latest.selectedAccountId
  await store.write(latest)
  return latest
}

/** A login Google won't name that expired with nothing to renew it can't sign in again. */
export const antigravityLoginIsDead = (
  login: NonNullable<AntigravityAccountState['currentAccount']>
): boolean => !login.identityKnown && login.cannotRefresh === true && login.expiredAt !== undefined

/** Stops the build when a new stored field, which may be a secret, would be sent. */
type OnlySummaryFields<Sent> = {
  [Field in keyof Sent]: Field extends keyof AntigravityAccountSummary ? unknown : never
}
type CurrentLogin = NonNullable<AntigravityAccountState['currentAccount']>
type LoginAdds<Field extends keyof CurrentLogin> = AddedReplyField<CurrentLogin, Field>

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
      profileOwnerMismatch: _profileOwnerMismatch,
      ...summary
    } = account
    return {
      ...(summary satisfies OnlySummaryFields<typeof summary>),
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
    ...(restoresSelectionAtLaunch
      ? ({ restoresSelectionAtLaunch: true as const } satisfies AddedReplyField<
          AntigravityAccountState,
          'restoresSelectionAtLaunch'
        >)
      : {}),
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
              ...(activeAccountId
                ? ({ accountId: activeAccountId } satisfies LoginAdds<'accountId'>)
                : {}),
              ...(known.expiresAt === undefined
                ? {}
                : known.expiresAt <= now
                  ? ({ expiredAt: known.expiresAt } satisfies LoginAdds<'expiredAt'>)
                  : ({ expiresIn: known.expiresAt - now } satisfies LoginAdds<'expiresIn'>)),
              ...(known.expiresAt !== undefined && known.cannotRefresh
                ? ({ cannotRefresh: true as const } satisfies LoginAdds<'cannotRefresh'>)
                : {})
            }
          : null
  }
}
