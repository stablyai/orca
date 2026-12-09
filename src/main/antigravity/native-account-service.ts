import type { AntigravityAccountState } from '../../shared/agent-accounts/antigravity/antigravity-account-types'
import { orderedAntigravityVault, reorderAntigravityVault } from './native-account-order'
import { createVaultMutationLock, renameAntigravityVaultAccount } from './native-account-rename'
import {
  parseAntigravityNativeCredential,
  type AntigravityNativeCredential
} from './native-credential-codec'
import { fetchGoogleIdentity } from './google-userinfo-identity'
import * as saved from './native-account-rewritten-login'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault,
  StoredAntigravityAccount
} from './native-account-store'
import * as loginView from './native-account-login-view'
import {
  prepareAntigravityLoginForLaunch,
  type AntigravityLaunchRestore
} from './native-account-launch-restore'
import type { AntigravityUsageReadDeps } from './native-account-usage-reading'
import * as commit from './native-account-selection-commit'
import type { AntigravityCredentialBackend } from './native-account-selection-commit'

export type { AntigravityLaunchRestore, AntigravityCredentialBackend }

export class AntigravityAccountService {
  private mutation: Promise<unknown> = Promise.resolve()
  private pending = 0
  // Queued or running operations that may wait on a keychain dialog.
  private prompting = 0
  private readonly logins: loginView.AntigravityLoginReader
  private readonly withVaultWrite = createVaultMutationLock()
  /** Sets or clears a saved account's display name atomically without prompting or waiting on a keychain dialog. */
  readonly renameAccount = (id: string, displayName: string | null) =>
    this.withVaultWrite(() => renameAntigravityVaultAccount(this.store, id, displayName))
  private readonly rewrittenLogins = new saved.AntigravityRewrittenLoginIdentity(
    () => this.lookupIdentity,
    () => this.now()
  )

  constructor(
    private readonly store: AntigravityAccountStore,
    private readonly backend: AntigravityCredentialBackend,
    private readonly now: () => number = Date.now,
    private readonly lookupIdentity = fetchGoogleIdentity,
    // Only the host's service restores at launch; absent, launches still refuse a moved login.
    private readonly launchRestore?: AntigravityLaunchRestore,
    private readonly accountSwitchingEnabled = () => false
  ) {
    this.logins = new loginView.AntigravityLoginReader(
      backend,
      store,
      (account, login) => this.matches(account, login),
      accountSwitchingEnabled,
      this.withVaultWrite
    )
  }

  /** Resolves once every account operation queued before it has finished. */
  settled = () => this.serialize(async () => {}, false)
  /** Clears cached keychain `cdat` matching after an in-app `agy` sign-in (#60744). */
  invalidateVerifiedKeychainRevision = () => this.logins.invalidateBeforeWrite().catch(() => {})

  readonly automaticSelectionIdle = () =>
    Boolean(this.backend.automaticSelection) && !this.logins.briefAccessFailed && this.pending === 0

  readonly automaticSelectionReady = async () =>
    this.automaticSelectionIdle() &&
    (await this.backend.automaticSelection?.()) === true &&
    this.automaticSelectionIdle()

  /** Never reads a login whose read could raise a keychain dialog: such a login is named from
   *  the last read while its keychain item is unchanged, else listed as signed in but unread. */
  async listAccounts(): Promise<AntigravityAccountState> {
    // Queued work may be waiting on a keychain dialog, which a keychain login lists without.
    const early = this.prompting > 0 ? await this.backend.readWithoutPrompt?.() : undefined
    return early && 'fingerprint' in early
      ? this.listKeychainLogin(early, false)
      : this.serialize(async () => {
          const quiet = await this.backend.readWithoutPrompt?.()
          return quiet && 'fingerprint' in quiet
            ? this.listKeychainLogin(quiet, true)
            : this.state(await this.reconcile(undefined, quiet))
        }, false)
  }

  private async listKeychainLogin(rev: loginView.AntigravityKeychainRevisionRef, persist: boolean) {
    const vault = await this.store.read()
    return this.summary(vault, await this.logins.listed(vault, rev, persist))
  }

  /** Reads only Orca's saved accounts, never agy's login, and waits on no other account work. */
  async readSelection(): Promise<{ selectedAccountId: string | null; accountIds: string[] }> {
    const ordered = orderedAntigravityVault(await this.store.read(), this.accountSwitchingEnabled())
    return {
      selectedAccountId: ordered.selectedAccountId,
      accountIds: ordered.accounts.map(({ id }) => id)
    }
  }

  reorderAccounts(accountIds: readonly string[]): Promise<void> {
    return this.serialize(
      () => reorderAntigravityVault(this.store, accountIds, this.accountSwitchingEnabled),
      false
    )
  }

  /** Runs a prompt-free usage read/cache operation inside this service's non-prompting queue. */
  runPromptFreeUsageOp<T>(
    operation: (deps: AntigravityUsageReadDeps, persistVerified: boolean) => Promise<T>,
    duringPrompt: 'parallel' | 'skip' = 'skip',
    signal?: AbortSignal
  ): Promise<T | undefined> {
    if (signal?.aborted || (this.prompting > 0 && duringPrompt === 'skip')) {
      return Promise.resolve(undefined)
    }
    if (this.prompting > 0) {
      return operation(this.usageReadDeps(), false)
    }
    return this.serialize(
      async () => (signal?.aborted ? undefined : operation(this.usageReadDeps(), true)),
      false
    )
  }

  private usageReadDeps(): AntigravityUsageReadDeps {
    return {
      store: this.store,
      withVaultWrite: this.withVaultWrite,
      backend: this.backend,
      logins: this.logins,
      accountSwitchingEnabled: this.accountSwitchingEnabled,
      parseCredential: this.backend.parse ?? parseAntigravityNativeCredential,
      matches: (account, current) => this.matches(account, current)
    }
  }

  /** Reads agy's login even where that may raise a keychain dialog; only for an explicit request. */
  readCurrentAccount(): Promise<AntigravityAccountState> {
    return this.serialize(async () => this.state(await this.reconcile()))
  }

  addCurrentAccount(options?: saved.AntigravityLoginSaveOptions): Promise<AntigravityAccountState> {
    return this.serialize(async () => {
      const { vault, current } = await this.reconcile()
      if (!current) {
        throw new Error('Sign in with agy on this execution host, then save the current account.')
      }
      return this.state(await this.saveCurrentLogin(vault, current, options))
    })
  }

  private saveCurrentLogin(
    vault: AntigravityAccountVault,
    current: AntigravityNativeCredential,
    options?: saved.AntigravityLoginSaveOptions
  ) {
    return saved.saveAntigravityLogin(vault, current, options, {
      store: this.store,
      withVaultWrite: this.withVaultWrite,
      readNative: () => this.backend.read(),
      now: this.now,
      matches: (account, login) => this.matches(account, login),
      identifyToSave: (login, saveOptions) =>
        this.rewrittenLogins.identifyToSave(login, saveOptions),
      updateSnapshot: (target, login) => this.updateSnapshot(target, login),
      savedAs: (target, accountId, replacing) => this.logins.savedAs(target, accountId, replacing)
    })
  }

  /** `switched` hears a write of agy's login as soon as it lands, even if a check after it fails,
   *  with the selection it replaced (read in this serialized step, so each sees its own). */
  selectAccount(
    id: string,
    switched?: commit.AntigravityAccountSwitchedCallback,
    guard?: commit.AntigravitySelectionGuard
  ): Promise<AntigravityAccountState> {
    if (guard && !this.automaticSelectionIdle()) {
      return Promise.reject(new commit.AntigravitySelectionSuperseded())
    }
    const runCommit = async () => {
      const login = guard
        ? { vault: await this.store.read(), current: await this.backend.read() }
        : await this.reconcile(id)
      return this.state(
        await commit.commitAntigravityAccountSelection(id, login, switched, guard, {
          ...this.usageReadDeps(),
          now: this.now,
          stillIdle: () => this.pending === 1,
          switchNative: this.switchNative.bind(this),
          updateSnapshot: this.updateSnapshot.bind(this)
        })
      )
    }
    return this.serialize(
      () => (guard ? commit.runBriefKeychainSelection(this.logins, runCommit) : runCommit()),
      !guard || process.platform === 'darwin'
    )
  }

  removeAccount(id: string): Promise<AntigravityAccountState> {
    return this.serialize(async () => {
      const { vault, current } = await this.reconcile()
      const account = vault.accounts.find((entry) => entry.id === id)
      if (!account) {
        throw new Error('Antigravity account was not found.')
      }
      if (current && this.matches(account, current)) {
        throw new Error('Switch agy to another account before removing the one it is signed in to.')
      }
      vault.accounts = vault.accounts.filter((entry) => entry.id !== id)
      vault.selectedAccountId = vault.selectedAccountId === id ? null : vault.selectedAccountId
      await this.store.write(vault)
      return this.state({ vault, current })
    })
  }

  /** `mayPrompt: false` (a chat start) never waits on a keychain dialog: it skips the restore while
   *  other account work runs, reads agy's login only briefly, and not again once that failed.
   *  Returns the selected account ('' when none) agy's login holds; null when `quiet` left it unread. */
  prepareForLaunch(options: { mayPrompt?: boolean; quiet?: boolean } = {}): Promise<string | null> {
    return prepareAntigravityLoginForLaunch(
      {
        store: this.store,
        readWithoutPrompt: this.backend.readWithoutPrompt?.bind(this.backend),
        logins: this.logins,
        launchRestore: this.launchRestore,
        isPrompting: () => this.prompting > 0,
        matches: (account, current) => this.matches(account, current),
        reconcile: async (id, quiet) => {
          const result = await this.reconcile(id, quiet)
          commit.requireVerifiedLogin(result)
          return result
        },
        identifyForLaunch: (current) => this.rewrittenLogins.identifyForLaunch(current),
        readNative: () => this.backend.read(),
        persistVerifiedLogin: (fingerprint) => this.logins.persistNoted(fingerprint),
        saveCurrentLogin: (vault, current, replacing) =>
          this.saveCurrentLogin(vault, current, { replacing }),
        switchNative: (selected, current) => this.switchNative(selected, current),
        serialize: (operation, mayPrompt) => this.serialize(operation, mayPrompt)
      },
      options
    )
  }

  private switchNative(
    selected: StoredAntigravityAccount,
    current: AntigravityNativeCredential | null,
    wrote?: () => void,
    beforeWrite?: () => void
  ) {
    return commit.writeAndVerifyAntigravitySelection(
      this.backend,
      selected,
      current,
      this.matches.bind(this),
      this.logins,
      wrote,
      beforeWrite
    )
  }

  private matches(account: StoredAntigravityAccount, current: AntigravityNativeCredential) {
    return loginView.antigravityLoginMatches(account, current, this.backend.parse)
  }

  /** `quiet`: what the caller already read without a prompt, so it isn't read twice. */
  private async reconcile(selectedId?: string, quiet?: loginView.AntigravityQuietRead) {
    const native = await this.logins.read(quiet)
    let vault = await this.store.read()
    let current = native.current
    let identifiedByLookup = false
    if (
      current &&
      !current.identity &&
      vault.accounts.some((account) => account.subject) &&
      !vault.accounts.some((account) => this.matches(account, current!))
    ) {
      identifiedByLookup = true
      current = await this.rewrittenLogins.identify(current, vault.accounts, (account, login) =>
        this.matches(account, login)
      )
      // Re-read after network identity lookup so a delayed read never restores an older vault.
      vault = await this.store.read()
    }
    this.logins.note(native.fingerprint, current, native.createdAt)
    if (selectedId !== undefined) {
      const selected = vault.accounts.find((account) => account.id === selectedId)
      if (!selected) {
        throw new Error('Antigravity account was not found.')
      }
      this.usageReadDeps().parseCredential(selected.credentials)
    }
    if (current && this.updateSnapshot(vault, current)) {
      await this.store.write(vault)
    }
    return { vault, current, fingerprint: native.fingerprint, identifiedByLookup }
  }

  private updateSnapshot(vault: AntigravityAccountVault, current: AntigravityNativeCredential) {
    return vault.pendingAutomaticSelection
      ? commit.reconcilePendingAntigravitySelection(vault, current, this.usageReadDeps())
      : loginView.refreshSavedAntigravityLogin(
          vault,
          current,
          (a) => this.matches(a, current),
          this.now()
        )
  }

  private state({ vault, current }: commit.AntigravityAccountLogin): AntigravityAccountState {
    return this.summary(vault, current ? this.logins.view(vault, current) : null)
  }

  private summary(
    vault: AntigravityAccountVault,
    login: loginView.AntigravityLoginView | 'unread' | null
  ) {
    const ordered = orderedAntigravityVault(vault, this.accountSwitchingEnabled())
    return loginView.antigravityAccountState(
      ordered,
      login,
      Boolean(this.launchRestore),
      this.now()
    )
  }

  private serialize<T>(operation: () => Promise<T>, mayPrompt = true): Promise<T> {
    const prompts = Number(mayPrompt)
    this.pending += 1
    this.prompting += prompts
    const next = this.mutation.then(operation, operation).finally(() => {
      this.pending -= 1
      this.prompting -= prompts
    })
    this.mutation = next.catch(() => undefined)
    return next
  }
}
