import type { AntigravityAccountState } from '../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { AntigravityAccountVault, VerifiedAntigravityLogin } from './native-account-store'

export type AntigravityLoginView = Omit<VerifiedAntigravityLogin, 'fingerprint' | 'createdAt'>

/** Resolves a cached Keychain view by exact fingerprint or matching `cdat` across in-place refreshes. */
export function matchVerifiedAntigravityLogin(
  vault: AntigravityAccountVault,
  fingerprint: string,
  createdAt?: string
): AntigravityLoginView | null {
  const stored = vault.verifiedLogin
  const exact = stored?.fingerprint === fingerprint
  const sameItem = Boolean(!exact && createdAt && stored?.createdAt === createdAt)
  const cached = exact || sameItem ? stored : null
  if (!cached) {
    return null
  }
  const saved =
    cached.subject &&
    vault.accounts.find(
      (entry) => entry.subject === cached.subject && entry.authMethod === cached.authMethod
    )
  const accountId = cached.accountId ?? (saved ? saved.id : null)
  if (exact) {
    return saved && !cached.accountId ? { ...cached, accountId: saved.id } : cached
  }
  return {
    email: cached.email,
    subject: cached.subject,
    authMethod: cached.authMethod,
    accountId,
    ...(cached.oauthGrant ? { oauthGrant: cached.oauthGrant } : {}),
    ...(cached.expiryRead ? { expiryRead: cached.expiryRead } : {})
  }
}

export function verifiedLoginChanged(
  cached: VerifiedAntigravityLogin | undefined,
  fingerprint: string,
  createdAt: string | undefined,
  next: AntigravityLoginView
): boolean {
  return (
    cached?.fingerprint !== fingerprint ||
    cached.createdAt !== createdAt ||
    cached.email !== next.email ||
    cached.subject !== next.subject ||
    cached.authMethod !== next.authMethod ||
    cached.accountId !== next.accountId ||
    cached.oauthGrant !== next.oauthGrant ||
    cached.expiresAt !== next.expiresAt ||
    cached.cannotRefresh !== next.cannotRefresh ||
    cached.expiryRead !== next.expiryRead
  )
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
        signedOutAt: _signedOutAt,
        ...summary
      } = account
      return summary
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
