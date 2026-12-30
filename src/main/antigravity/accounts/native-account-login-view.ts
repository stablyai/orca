import type { AntigravityNativeCredential } from '../credentials/native-credential-codec'
import {
  keychainAccessIsBrief,
  type AntigravityKeychainRevision
} from '../credentials/native-macos-credentials'
import { takeOverReplacedSelection } from './native-account-rewritten-login'
import {
  AntigravityLaunchRestoreError,
  antigravityLoginView,
  backfillVerifiedCreatedAt,
  refreshedInPlaceLogin,
  resolveCachedLoginAccount,
  sameVerifiedLogin,
  verifiedAntigravityLogin,
  type AntigravityLoginResolver
} from './native-account-state'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault,
  VerifiedAntigravityLogin
} from './native-account-store'

export { AntigravityLaunchRestoreError }

/** A keychain item's revision, whose `fingerprint` changes whenever its login is rewritten, or
 *  the login itself where it is stored somewhere reading it raises no dialog. */
export type AntigravityQuietRead =
  | AntigravityKeychainRevision
  | { credential: AntigravityNativeCredential | null }

export type AntigravityLoginView = Omit<VerifiedAntigravityLogin, 'fingerprint' | 'createdAt'>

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
  // What an allowed read found, so a usage read of the same keychain item needs no second question.
  private held: AntigravityLoginReader['lastRead'] = null
  // Why the latest read under a fingerprint failed, so launches don't raise the dialog again.
  private refused: { fingerprint: string; error: unknown } | null = null
  /** A brief access (a chat start's) failed; a read that may wait on the dialog clears it. */
  briefAccessFailed = false
  /** How many times agy's login was `forget`-ed for an in-place rewrite. */
  rewrites = 0

  constructor(
    private readonly backend: LoginBackend,
    private readonly store: AntigravityAccountStore,
    private readonly resolveLogin: AntigravityLoginResolver,
    private readonly accountSwitchingEnabled = () => false,
    private readonly withVaultWrite = <T>(operation: () => Promise<T>) => operation(),
    // While Orca's sign-in runs, agy may rewrite its login in place under the same `cdat`.
    private readonly signInHoldsLogin = () => false,
    private readonly importLogin?: (
      vault: AntigravityAccountVault,
      login: AntigravityNativeCredential
    ) => boolean
  ) {}

  private questions = 0

  get asking() {
    return this.questions > 0
  }

  async readOnClick(quiet?: AntigravityQuietRead) {
    this.questions++
    try {
      const before = quiet ?? (await this.backend.readWithoutPrompt?.())
      const revision = this.rewrites
      const read = await this.read(before)
      return { ...read, revision, keychain: !!before && 'fingerprint' in before }
    } finally {
      this.questions--
    }
  }

  async checkClick(read: Awaited<ReturnType<AntigravityLoginReader['readOnClick']>>) {
    if (!read.keychain) {
      return
    }
    const latest = await this.backend.readWithoutPrompt?.()
    if (
      !latest ||
      !('fingerprint' in latest) ||
      read.fingerprint !== latest.fingerprint ||
      read.revision !== this.rewrites
    ) {
      throw new Error('The Antigravity login changed. Try again.')
    }
  }

  refusedRead(fingerprint: string): boolean {
    return this.refused?.fingerprint === fingerprint
  }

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
    const rewritesBefore = this.rewrites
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
    return this.rewrites === rewritesBefore &&
      before?.settled &&
      after &&
      'fingerprint' in after &&
      after.fingerprint === before.fingerprint
      ? { current, fingerprint: before.fingerprint, createdAt: before.createdAt }
      : { current, fingerprint: null }
  }

  /** agy's login was saved as `accountId`: the selection it signed in over follows it, and, as a
   *  login saved without a name can't be found again by name, the cached view of agy's login names
   *  that account while its keychain item is unchanged. Whether `vault` changed. */
  async savedAs(
    vault: AntigravityAccountVault,
    accountId: string | undefined,
    replacing: string | undefined,
    identified?: AntigravityNativeCredential
  ): Promise<boolean> {
    const took = takeOverReplacedSelection(vault, accountId, replacing)
    const cached = vault.verifiedLogin
    if (!accountId || !cached || (cached.accountId === accountId && cached.subject !== null)) {
      return took
    }
    const quiet = await this.backend.readWithoutPrompt?.().catch(() => undefined)
    if (!quiet || !('fingerprint' in quiet) || quiet.fingerprint !== cached.fingerprint) {
      return took
    }
    vault.verifiedLogin = identified
      ? {
          fingerprint: cached.fingerprint,
          ...(cached.createdAt ? { createdAt: cached.createdAt } : {}),
          ...this.view(vault, identified)
        }
      : { ...cached, accountId }
    return true
  }

  note(
    fingerprint: string | null,
    current: AntigravityNativeCredential | null,
    createdAt?: string
  ): void {
    this.lastRead = fingerprint && current ? { fingerprint, createdAt, current } : null
    this.held = this.lastRead
  }

  heldLogin(fingerprint: string): AntigravityNativeCredential | null {
    return this.held?.fingerprint === fingerprint ? this.held.current : null
  }

  /** Attaches the last verified read to `vault` without discarding it until the caller's write succeeds. */
  applyVerified(
    vault: AntigravityAccountVault,
    current?: AntigravityNativeCredential
  ): { matched: boolean; changed: boolean; finish: () => void } {
    // Keep a newer login and its fingerprint in the same vault write, even when choosing a different row.
    const imported = current && this.importLogin?.(vault, current)
    const read = this.lastRead
    if (!read || (current && current.contents !== read.current.contents)) {
      return { matched: false, changed: !!imported, finish: () => {} }
    }
    const login = current ?? read.current
    const entry = verifiedAntigravityLogin(
      read.fingerprint,
      read.createdAt,
      this.view(vault, login)
    )
    const changed = !sameVerifiedLogin(vault.verifiedLogin, entry)
    if (changed) {
      vault.verifiedLogin = entry
    }
    return {
      matched: true,
      changed: changed || !!imported,
      finish: () => {
        if (this.lastRead === read) {
          this.lastRead = null
        }
      }
    }
  }

  /** Persists reconciled vault changes and syncs or clears `verifiedLogin` on disk. */
  async syncReconciled(
    vault: AntigravityAccountVault,
    refreshSnapshot: ((vault: AntigravityAccountVault) => boolean) | null,
    hasVerified: boolean,
    syncCache: boolean,
    rewritesBefore: number,
    recoveredSelection: string | null
  ): Promise<AntigravityAccountVault> {
    const pending = vault.pendingManualSelection
    const syncVerified = syncCache && Boolean(vault.accounts.length || vault.verifiedLogin)
    if (!refreshSnapshot && !syncVerified) {
      return vault
    }
    const write = this.withVaultWrite(async () => {
      if (!refreshSnapshot && this.rewrites !== rewritesBefore) {
        return vault
      }
      const target = await this.store.read()
      const snapshotChanged = refreshSnapshot?.(target)
      if (!syncVerified) {
        if (snapshotChanged) {
          await this.store.write(target)
        }
        return target
      }
      const applied =
        hasVerified && this.rewrites === rewritesBefore ? this.applyVerified(target) : null
      let changed = applied?.changed ?? false
      if (pending && target.pendingManualSelection === pending) {
        target.selectedAccountId = recoveredSelection ?? target.selectedAccountId
        delete target.pendingManualSelection
        changed = true
      }
      if (!applied?.matched && target.verifiedLogin) {
        delete target.verifiedLogin
        changed = true
      }
      if (snapshotChanged || changed) {
        await this.store.write(target)
      }
      applied?.finish()
      return target
    })
    return refreshSnapshot ? write : write.catch(() => vault)
  }

  /** Persists the last verified read into the vault so refreshes and restarts can attribute it. */
  async persistLastRead(): Promise<void> {
    if (this.lastRead) {
      await this.flushLastRead(this.lastRead, this.rewrites)
    }
  }

  private async flushLastRead(
    read: NonNullable<AntigravityLoginReader['lastRead']>,
    rewritesBefore: number,
    vault?: AntigravityAccountVault
  ): Promise<void> {
    await this.withVaultWrite(async () => {
      if (this.rewrites !== rewritesBefore || this.lastRead !== read) {
        return
      }
      const latest = await this.store.read()
      const applied = this.applyVerified(latest)
      if (applied.changed) {
        await this.store.write(latest)
      }
      if (vault && latest.verifiedLogin) {
        vault.verifiedLogin = latest.verifiedLogin
      }
      applied.finish()
    }).catch(() => undefined)
  }

  /** agy's login is about to be rewritten in place, which keeps its keychain item's `cdat`, so no
   *  earlier read may name the login that follows. */
  async forget(): Promise<void> {
    this.lastRead = null
    this.held = null
    this.rewrites += 1
    await this.withVaultWrite(async () => {
      const vault = await this.store.read()
      if (vault.verifiedLogin) {
        delete vault.verifiedLogin
        await this.store.write(vault)
      }
    })
    // Bump again after disk deletion so a concurrent snapshot that read the pre-delete vault fails its check.
    this.rewrites += 1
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
    if (
      !vault.selectedAccountId ||
      (!vault.pendingManualSelection && login?.accountId === vault.selectedAccountId)
    ) {
      return vault.selectedAccountId ?? ''
    }
    if (this.refused?.fingerprint === quiet.fingerprint) {
      throw this.refused.error
    }
    return null
  }

  /** The login last read while agy's keychain item still has `fingerprint`, kept in the vault so it
   *  outlives a restart; null when agy rewrote its login since. `persist: false` writes nothing, for
   *  callers outside the account queue whose vault write could undo a queued one. `createdAt`: the
   *  item's `cdat`, given only where a login agy refreshed in place may still be named. */
  async known(
    vault: AntigravityAccountVault,
    fingerprint: string,
    persist = true,
    createdAt?: string
  ): Promise<AntigravityLoginView | null> {
    const read = this.lastRead
    if (read) {
      const rewritesBefore = this.rewrites
      const next = this.view(vault, read.current)
      const exact = read.fingerprint === fingerprint
      const entry = verifiedAntigravityLogin(read.fingerprint, read.createdAt, next)
      const view = exact ? next : refreshedInPlaceLogin(entry, createdAt, this.signInHoldsLogin())
      if (persist && (exact || view)) {
        await this.flushLastRead(read, rewritesBefore, vault)
      }
      return view
    }
    const exactCached =
      vault.verifiedLogin?.fingerprint === fingerprint ? vault.verifiedLogin : null
    if (persist && exactCached && !exactCached.createdAt && createdAt) {
      const rewritesBefore = this.rewrites
      await backfillVerifiedCreatedAt(
        this.store,
        this.withVaultWrite,
        exactCached,
        fingerprint,
        createdAt,
        () => this.rewrites === rewritesBefore
      )
    }
    const cached =
      exactCached ?? refreshedInPlaceLogin(vault.verifiedLogin, createdAt, this.signInHoldsLogin())
    return resolveCachedLoginAccount(vault, cached)
  }

  /** What a listing shows for agy's login: `known`'s, or unread when nothing is known, or when an
   *  older build cached it and so said nothing of its expiry (until it is read once). */
  async listed(
    vault: AntigravityAccountVault,
    fingerprint: string,
    persist: boolean,
    createdAt?: string
  ): Promise<AntigravityLoginView | 'unread'> {
    const login = await this.known(vault, fingerprint, persist, createdAt)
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
    return antigravityLoginView(vault, current, this.resolveLogin, this.accountSwitchingEnabled())
  }
}
