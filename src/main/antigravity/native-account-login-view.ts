import type { AntigravityNativeCredential } from './native-credential-codec'
import { keychainAccessIsBrief, type AntigravityKeychainRevision } from './native-macos-credentials'
import { takeOverReplacedSelection } from './native-account-rewritten-login'
import { antigravityOAuthGrant } from './native-account-usage-schema'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault,
  StoredAntigravityAccount
} from './native-account-store'
import {
  AntigravityLaunchRestoreError,
  antigravityAccountState,
  antigravityLoginMatches,
  matchesKeychainRevision,
  normalizeKeychainRevision,
  refreshSavedAntigravityLogin,
  stripStaleExpiresAt,
  verifiedLoginEquals,
  type AntigravityKeychainRevisionRef,
  type AntigravityLoginView
} from './native-account-keychain-revision'

export {
  AntigravityLaunchRestoreError,
  antigravityAccountState,
  antigravityLoginMatches,
  refreshSavedAntigravityLogin,
  type AntigravityKeychainRevisionRef,
  type AntigravityLoginView
}

/** A keychain item's revision, whose `fingerprint` changes whenever its login is rewritten, or
 *  the login itself where it is stored somewhere reading it raises no dialog. */
export type AntigravityQuietRead =
  | AntigravityKeychainRevision
  | { credential: AntigravityNativeCredential | null }

/** What one restore read of agy's login itself, until it wrote one. */
export type AntigravityLoginEvidence = { login?: AntigravityNativeCredential | null }

type LoginBackend = {
  read(): Promise<AntigravityNativeCredential | null>
  readWithoutPrompt?(): Promise<AntigravityQuietRead>
}

/** Reads agy's login and remembers, by its keychain item's fingerprint, which account the last read
 *  found, so a listing can name it without the read and the keychain dialog it may raise. */
export class AntigravityLoginReader {
  // The latest login read under a fingerprint that held still across the read, until a listing
  // keeps it in the vault.
  private lastRead: {
    fingerprint: string
    createdAt?: string
    current: AntigravityNativeCredential
  } | null = null
  /** Bumped on every keychain invalidation so stale listings cannot backfill a dropped `createdAt`. */
  private invalidationGeneration = 0
  /** Keeps cdat-only vault matches disabled if invalidation could not flush to disk. */
  private persistedCdatRevoked = false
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
    private readonly accountSwitchingEnabled = () => false,
    private readonly withVaultWrite: <T>(op: () => Promise<T>) => Promise<T> = (op) => op()
  ) {}

  /** `quiet`: what the caller already read without a prompt. `fingerprint`: the keychain item's,
   *  when it held still across the read, so the login read is the one it names. */
  async read(quiet?: AntigravityQuietRead): Promise<{
    current: AntigravityNativeCredential | null
    fingerprint: string | null
    createdAt?: string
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
    const sameKeychainItem = Boolean(
      before?.settled && after && 'fingerprint' in after && after.fingerprint === before.fingerprint
    )
    return {
      current,
      fingerprint: sameKeychainItem && before ? before.fingerprint : null,
      ...(sameKeychainItem && before?.createdAt ? { createdAt: before.createdAt } : {})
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

  /** Drops cached `cdat` attribution before Orca overwrites the keychain item in place (`-U`) (#60744). */
  async invalidateBeforeWrite(): Promise<void> {
    const generation = ++this.invalidationGeneration
    this.persistedCdatRevoked = true
    this.lastRead = null
    await this.withVaultWrite(async () => {
      const vault = await this.store.read()
      if (vault.verifiedLogin?.createdAt) {
        const { createdAt: _dropped, ...withoutCreatedAt } = vault.verifiedLogin
        vault.verifiedLogin = withoutCreatedAt
        await this.store.write(vault)
      }
      if (generation === this.invalidationGeneration) {
        this.persistedCdatRevoked = false
      }
    })
  }

  async persistNoted(fingerprint: string, createdAt?: string): Promise<void> {
    await this.withVaultWrite(async () => {
      const vault = await this.store.read().catch(() => null)
      if (vault) {
        await this.knownCore(
          vault,
          createdAt ? { fingerprint, createdAt } : fingerprint,
          true,
          (op) => op()
        )
      }
    })
  }

  note(
    fingerprint: string | null,
    current: AntigravityNativeCredential | null,
    createdAt?: string
  ): void {
    if (fingerprint && current) {
      this.persistedCdatRevoked = false
      this.lastRead = { fingerprint, ...(createdAt ? { createdAt } : {}), current }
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
    // Launch authority stays fingerprint-strict so an external `-U` sign-in forces a real keychain read (#60744).
    const login = await this.known(vault, quiet.fingerprint, persist)
    if (!vault.selectedAccountId || login?.accountId === vault.selectedAccountId) {
      return vault.selectedAccountId ?? ''
    }
    if (this.refused?.fingerprint === quiet.fingerprint) {
      throw this.refused.error
    }
    return null
  }

  /** The login last read while agy's keychain item still matches `revision` (fingerprint or `cdat`),
   *  kept in the vault so it outlives restarts and in-place OAuth refreshes (#60744). */
  async known(
    vault: AntigravityAccountVault,
    revisionRef: AntigravityKeychainRevisionRef,
    persist = true
  ): Promise<AntigravityLoginView | null> {
    return this.knownCore(vault, revisionRef, persist, this.withVaultWrite)
  }

  private async knownCore(
    vault: AntigravityAccountVault,
    revisionRef: AntigravityKeychainRevisionRef,
    persist: boolean,
    runWrite: <T>(op: () => Promise<T>) => Promise<T>
  ): Promise<AntigravityLoginView | null> {
    const generation = this.invalidationGeneration
    const revision = normalizeKeychainRevision(revisionRef)
    const { fingerprint, createdAt } = revision
    if (!this.lastRead || !matchesKeychainRevision(this.lastRead, revision)) {
      const vaultMatch =
        vault.verifiedLogin &&
        (this.persistedCdatRevoked
          ? vault.verifiedLogin.fingerprint === fingerprint
          : matchesKeychainRevision(vault.verifiedLogin, revision))
          ? vault.verifiedLogin
          : null
      if (!vaultMatch) {
        return null
      }
      const inPlaceRefresh = vaultMatch.fingerprint !== fingerprint
      // Drop pre-refresh expiresAt on cdat-only match without rewriting fingerprint so launches still re-verify (#60744).
      const baseCached = inPlaceRefresh ? stripStaleExpiresAt(vaultMatch) : vaultMatch
      if (
        !inPlaceRefresh &&
        createdAt &&
        !vaultMatch.createdAt &&
        persist &&
        !this.persistedCdatRevoked
      ) {
        await runWrite(async () => {
          if (generation !== this.invalidationGeneration || this.persistedCdatRevoked) {
            return
          }
          const latest = await this.store.read()
          if (
            latest.verifiedLogin?.fingerprint === fingerprint &&
            !latest.verifiedLogin.createdAt
          ) {
            latest.verifiedLogin = { ...latest.verifiedLogin, createdAt }
            await this.store.write(latest)
          }
        }).catch(() => undefined)
      }
      // The login may have been saved since it was read.
      const saved =
        baseCached.subject &&
        vault.accounts.find(
          (entry) =>
            entry.subject === baseCached.subject && entry.authMethod === baseCached.authMethod
        )
      return saved && !baseCached.accountId ? { ...baseCached, accountId: saved.id } : baseCached
    }
    const rawNext = this.view(vault, this.lastRead.current)
    // Never promote an unverified fingerprint on a cdat-only lastRead match; return display view with zero vault writes (#60744).
    if (this.lastRead.fingerprint !== fingerprint) {
      return stripStaleExpiresAt(rawNext)
    }
    const nextCreatedAt = createdAt ?? this.lastRead.createdAt
    if (!persist) {
      return rawNext
    }
    this.lastRead = null
    await runWrite(async () => {
      const latest = await this.store.read()
      if (!verifiedLoginEquals(latest.verifiedLogin, fingerprint, nextCreatedAt, rawNext)) {
        latest.verifiedLogin = {
          fingerprint,
          ...(nextCreatedAt ? { createdAt: nextCreatedAt } : {}),
          ...rawNext
        }
        await this.store.write(latest)
      }
    }).catch(() => undefined)
    return rawNext
  }

  /** What a listing shows for agy's login: `known`'s, or unread when nothing is known, or when an
   *  older build cached it and so said nothing of its expiry (until it is read once). */
  async listed(
    vault: AntigravityAccountVault,
    revisionRef: AntigravityKeychainRevisionRef,
    persist: boolean
  ): Promise<AntigravityLoginView | 'unread'> {
    const login = await this.known(vault, revisionRef, persist)
    return login?.expiryRead ? login : 'unread'
  }

  /** Who holds agy's login after a failed restore: read now without a dialog, or what that
   *  restore read itself before any write. Uses strict fingerprint matching so an in-place `-U` write
   *  cannot misattribute to the displaced account (#60744). */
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
      email: current.identity ? current.identity.email : (active?.email ?? null),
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
