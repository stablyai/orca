import type { AntigravityAccountState } from '../../shared/agent-accounts/antigravity/antigravity-account-types'
import {
  parseAntigravityNativeCredential,
  readAgyCredentialEmail,
  type AntigravityNativeCredential
} from './native-credential-codec'
import { keychainAccessIsBrief, type AntigravityKeychainRevision } from './native-macos-credentials'
import { takeOverReplacedSelection } from './native-account-rewritten-login'
import { antigravityOAuthGrant } from './native-account-usage-schema'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault,
  StoredAntigravityAccount,
  VerifiedAntigravityLogin
} from './native-account-store'

/** A keychain item's revision, whose `fingerprint` changes whenever its login is rewritten, or
 *  the login itself where it is stored somewhere reading it raises no dialog. */
export type AntigravityQuietRead =
  | AntigravityKeychainRevision
  | { credential: AntigravityNativeCredential | null }

export type AntigravityLoginView = Omit<VerifiedAntigravityLogin, 'fingerprint'>

/** What one restore read of agy's login itself, until it wrote one. */
export type AntigravityLoginEvidence = { login?: AntigravityNativeCredential | null }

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

type LoginBackend = {
  read(): Promise<AntigravityNativeCredential | null>
  readWithoutPrompt?(): Promise<AntigravityQuietRead>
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

/** Reads agy's login and remembers, by its keychain item's fingerprint, which account the last read
 *  found, so a listing can name it without the read and the keychain dialog it may raise. */
export class AntigravityLoginReader {
  // The latest login read under a fingerprint that held still across the read, until a listing
  // keeps it in the vault.
  private lastRead: { fingerprint: string; current: AntigravityNativeCredential } | null = null
  // Why the latest read under a fingerprint failed, so launches don't raise the dialog again.
  private refused: { fingerprint: string; error: unknown } | null = null
  /** A brief access (a chat start's) failed; a read that may wait on the dialog clears it. */
  briefAccessFailed = false

  constructor(
    private readonly backend: LoginBackend,
    private readonly store: AntigravityAccountStore,
    private readonly matches: (
      account: StoredAntigravityAccount,
      current: AntigravityNativeCredential
    ) => boolean,
    private readonly accountSwitchingEnabled = () => false
  ) {}

  /** `quiet`: what the caller already read without a prompt. `fingerprint`: the keychain item's,
   *  when it held still across the read, so the login read is the one it names. */
  async read(quiet?: AntigravityQuietRead): Promise<{
    current: AntigravityNativeCredential | null
    fingerprint: string | null
  }> {
    // A failed quiet read leaves the read itself to answer, as before quiet reads existed.
    const quietRead = () => this.backend.readWithoutPrompt?.().catch(() => undefined)
    let before = quiet ?? (await quietRead())
    if (before && 'credential' in before) {
      return { current: before.credential, fingerprint: null }
    }
    const brief = keychainAccessIsBrief()
    const wait = before && !brief ? before.stableFrom - Date.now() : 0
    if (wait > 0 && wait <= 1000) {
      // A write later in the item's last second would keep its fingerprint, so only a read begun
      // after that second can vouch for the login it finds.
      await new Promise((resolve) => setTimeout(resolve, wait))
      before = await quietRead()
      if (before && 'credential' in before) {
        return { current: before.credential, fingerprint: null }
      }
    }
    let current: AntigravityNativeCredential | null
    try {
      current = await this.backend.read()
    } catch (error) {
      // A brief read gave up early, so a launch that can wait for the dialog may still ask.
      if (!brief) {
        this.refused = before ? { fingerprint: before.fingerprint, error } : null
      }
      throw error
    }
    this.refused = null
    this.briefAccessFailed &&= brief
    const after = before ? await quietRead() : undefined
    return {
      current,
      fingerprint:
        before?.settled &&
        after &&
        'fingerprint' in after &&
        after.fingerprint === before.fingerprint
          ? before.fingerprint
          : null
    }
  }

  /** agy's login was saved as `accountId`: the selection it signed in over follows it, and, as a
   *  login saved without a name can't be found again by name, the cached view of agy's login names
   *  that account while its keychain item is unchanged. Whether `vault` changed. */
  async savedAs(
    vault: AntigravityAccountVault,
    accountId: string | undefined,
    replacing: string | undefined
  ): Promise<boolean> {
    const took = takeOverReplacedSelection(vault, accountId, replacing)
    const cached = vault.verifiedLogin
    if (!accountId || !cached || cached.subject !== null || cached.accountId) {
      return took
    }
    const quiet = await this.backend.readWithoutPrompt?.().catch(() => undefined)
    if (!quiet || !('fingerprint' in quiet) || quiet.fingerprint !== cached.fingerprint) {
      return took
    }
    vault.verifiedLogin = { ...cached, accountId }
    return true
  }

  note(fingerprint: string | null, current: AntigravityNativeCredential | null): void {
    if (fingerprint && current) {
      this.lastRead = { fingerprint, current }
    }
  }

  /** For a launch, where reading agy's login may raise a keychain dialog: the selected account
   *  ('' when none) when the last read under the fingerprint found it, else null; throws the last
   *  read's error when it failed under this fingerprint, so the launch doesn't raise it again. */
  async settlesLaunch(
    quiet: AntigravityQuietRead | undefined,
    persist: boolean
  ): Promise<string | null> {
    if (!quiet || !('fingerprint' in quiet)) {
      return null
    }
    const vault = await this.store.read()
    const login = await this.known(vault, quiet.fingerprint, persist)
    if (!vault.selectedAccountId || login?.accountId === vault.selectedAccountId) {
      return vault.selectedAccountId ?? ''
    }
    if (this.refused?.fingerprint === quiet.fingerprint) {
      throw this.refused.error
    }
    return null
  }

  /** The login last read while agy's keychain item still has `fingerprint`, kept in the vault so it
   *  outlives a restart; null when agy rewrote its login since. `persist: false` writes nothing, for
   *  callers outside the account queue whose vault write could undo a queued one. */
  async known(
    vault: AntigravityAccountVault,
    fingerprint: string,
    persist = true
  ): Promise<AntigravityLoginView | null> {
    if (this.lastRead?.fingerprint !== fingerprint) {
      const cached = vault.verifiedLogin?.fingerprint === fingerprint ? vault.verifiedLogin : null
      // The login may have been saved since it was read.
      const saved =
        cached?.subject &&
        vault.accounts.find(
          (entry) => entry.subject === cached.subject && entry.authMethod === cached.authMethod
        )
      return cached && saved && !cached.accountId ? { ...cached, accountId: saved.id } : cached
    }
    const next = this.view(vault, this.lastRead.current)
    if (!persist) {
      return next
    }
    this.lastRead = null
    const cached = vault.verifiedLogin
    if (
      cached?.fingerprint !== fingerprint ||
      cached.email !== next.email ||
      cached.subject !== next.subject ||
      cached.authMethod !== next.authMethod ||
      cached.accountId !== next.accountId ||
      cached.oauthGrant !== next.oauthGrant ||
      cached.expiresAt !== next.expiresAt ||
      cached.cannotRefresh !== next.cannotRefresh ||
      cached.expiryRead !== next.expiryRead
    ) {
      vault.verifiedLogin = { fingerprint, ...next }
      // Only a cache: losing it costs one read on request.
      await this.store.write(vault).catch(() => undefined)
    }
    return next
  }

  /** What a listing shows for agy's login: `known`'s, or unread when nothing is known, or when an
   *  older build cached it and so said nothing of its expiry (until it is read once). */
  async listed(
    vault: AntigravityAccountVault,
    fingerprint: string,
    persist: boolean
  ): Promise<AntigravityLoginView | 'unread'> {
    const login = await this.known(vault, fingerprint, persist)
    return login?.expiryRead ? login : 'unread'
  }

  /** Who holds agy's login after a failed restore: read now without a dialog, or what that
   *  restore read itself before any write. */
  async holderAfterFailure(seen: AntigravityLoginEvidence): Promise<string | null> {
    const quiet = await this.backend.readWithoutPrompt?.().catch(() => undefined)
    const vault = await this.store.read()
    if (quiet && 'fingerprint' in quiet) {
      return (await this.known(vault, quiet.fingerprint, false))?.accountId ?? null
    }
    const login = quiet ? quiet.credential : seen.login
    return login ? this.view(vault, login).accountId : null
  }

  /** Which account `current` is, as far as the saved ones tell. */
  view(vault: AntigravityAccountVault, current: AntigravityNativeCredential): AntigravityLoginView {
    const active = vault.accounts.find((entry) => this.matches(entry, current))
    return {
      email: current.identity
        ? (current.identity.email ?? readAgyCredentialEmail(current.contents))
        : (active?.email ?? readAgyCredentialEmail(current.contents)),
      subject: current.identity?.subject ?? active?.subject ?? null,
      authMethod: current.authMethod,
      accountId: active?.id ?? null,
      oauthGrant: this.accountSwitchingEnabled() ? antigravityOAuthGrant(current) : undefined,
      ...(current.accessTokenExpiresAt === null ? {} : { expiresAt: current.accessTokenExpiresAt }),
      ...(current.refreshToken ? {} : { cannotRefresh: true as const }),
      expiryRead: true
    }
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
