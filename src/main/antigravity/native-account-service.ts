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
import * as stateHelpers from './native-account-state'
import * as launch from './native-account-launch-restore'
import type { AntigravityUsageReadDeps } from './native-account-usage-reading'
import * as commit from './native-account-selection-commit'

export type { AntigravityLaunchRestore } from './native-account-launch-restore'
export type AntigravityCredentialBackend = commit.AntigravityCredentialBackend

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
  /** agy rewrote its login itself, as Orca's sign-in has it do. */
  readonly forgetLogin = () => this.logins.forget()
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
    private readonly launchRestore?: launch.AntigravityLaunchRestore,
    private readonly accountSwitchingEnabled = () => false
  ) {
    this.logins = new loginView.AntigravityLoginReader(
      backend,
      store,
      (account, login) => this.matches(account, login),
      accountSwitchingEnabled,
      this.withVaultWrite,
      () => this.launchRestore?.signInHoldsLogin() ?? false
    )
  }

  /** Resolves once every account operation queued before it has finished. */
  readonly settled = (): Promise<void> => this.serialize(async () => {}, false)

  // A second quota read can make an automatic selection appear busy before it commits.
  readonly serializeAutomaticSwitch = createVaultMutationLock()

  private readonly automaticSelection = commit.antigravityAutomaticSelectionGate(() => ({
    backend: this.backend,
    briefAccessFailed: this.logins.briefAccessFailed,
    pending: this.pending
  }))
  readonly automaticSelectionBlock = this.automaticSelection.check

  /** Never reads a login whose read could raise a keychain dialog: such a login is named from
   *  the last read while its keychain item is unchanged, else listed as signed in but unread. */
  async listAccounts(): Promise<AntigravityAccountState> {
    const listKeychain = async (fingerprint: string, persist: boolean, createdAt?: string) => {
      const vault = await this.store.read()
      return this.summary(vault, await this.logins.listed(vault, fingerprint, persist, createdAt))
    }
    // Queued work may be waiting on a keychain dialog, which a keychain login lists without.
    const early = this.prompting > 0 ? await this.backend.readWithoutPrompt?.() : undefined
    return early && 'fingerprint' in early
      ? listKeychain(early.fingerprint, false, early.createdAt)
      : this.serialize(async () => {
          const quiet = await this.backend.readWithoutPrompt?.()
          return quiet && 'fingerprint' in quiet
            ? listKeychain(quiet.fingerprint, true, quiet.createdAt)
            : this.state(await this.reconcile(undefined, quiet))
        }, false)
  }

  /** Reads only Orca's saved accounts, never agy's login, and waits on no other account work. */
  readonly readSelection = () =>
    stateHelpers.readAntigravityVaultSelection(this.store, this.accountSwitchingEnabled)

  readonly reorderAccounts = (accountIds: readonly string[]): Promise<void> =>
    this.serialize(
      () =>
        this.withVaultWrite(() =>
          reorderAntigravityVault(this.store, accountIds, this.accountSwitchingEnabled)
        ),
      false
    )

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

  private usageReadDeps = (): AntigravityUsageReadDeps => ({
    store: this.store,
    withVaultWrite: this.withVaultWrite,
    backend: this.backend,
    logins: this.logins,
    accountSwitchingEnabled: this.accountSwitchingEnabled,
    parseCredential: this.backend.parse ?? parseAntigravityNativeCredential,
    matches: this.matches
  })

  /** Reads agy's login even where that may raise a keychain dialog; only for an explicit request. */
  readonly readCurrentAccount = (): Promise<AntigravityAccountState> =>
    this.serialize(async () => this.state(await this.reconcile()))

  addCurrentAccount(options?: saved.AntigravityLoginSaveOptions): Promise<AntigravityAccountState> {
    const add = async () => {
      const { vault, current } = await this.reconcile()
      if (!current) {
        throw new Error('Sign in with agy on this execution host, then save the current account.')
      }
      return this.state(await this.saveCurrentLogin(vault, current, options))
    }
    return this.serialize(() => launch.withSwitchWindow(this.launchRestore, null, add))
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
      matches: this.matches,
      identifyToSave: (l, o) => this.rewrittenLogins.identifyToSave(l, o),
      updateSnapshot: (target, login) => this.updateSnapshot(target, login),
      logins: this.logins
    })
  }

  /** `switched` hears a write of agy's login as soon as it lands, even if a check after it fails,
   *  with the selection it replaced (read in this serialized step, so each sees its own). */
  selectAccount(
    id: string,
    switched?: commit.AntigravityAccountSwitchedCallback,
    guard?: commit.AntigravitySelectionGuard
  ): Promise<AntigravityAccountState> {
    const block = guard && this.automaticSelection.now()
    if (block) {
      return this.automaticSelection.rejection(block)
    }
    const runCommit = async () => {
      const login = guard
        ? { vault: await this.store.read(), current: await this.backend.read() }
        : await this.reconcile(id)
      return this.state(
        await commit.commitAntigravityAccountSelection(id, login, switched, guard, {
          ...this.usageReadDeps(),
          withVaultWrite: this.withVaultWrite,
          stillIdle: () => this.pending === 1,
          switchNative: this.switchNative,
          updateSnapshot: this.updateSnapshot,
          launchRestore: this.launchRestore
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
      const { vault: initial, current } = await this.reconcile()
      const account = initial.accounts.find((entry) => entry.id === id)
      if (!account) {
        throw new Error('Antigravity account was not found.')
      }
      if (current && this.matches(account, current)) {
        throw new Error('Switch agy to another account before removing the one it is signed in to.')
      }
      const vault = await this.withVaultWrite(() =>
        stateHelpers.removeAntigravityVaultAccount(this.store, id)
      )
      return this.state({ vault, current })
    })
  }

  /** Persists the host's drifting-account set without prompting or blocking account operations. */
  readonly syncDriftingAccounts = () =>
    launch.syncAntigravityDriftingAccounts(this.store, this.withVaultWrite, this.launchRestore)

  /** `mayPrompt: false` (a chat start) never waits on a keychain dialog: it skips the restore while
   *  other account work runs, reads agy's login only briefly, and not again once that failed.
   *  Returns the selected account ('' when none) agy's login holds; null when `quiet` left it
   *  unread or skipped an external saved account. */
  prepareForLaunch(options: { mayPrompt?: boolean; quiet?: boolean } = {}): Promise<string | null> {
    return launch.prepareAntigravityLoginForLaunch(
      {
        store: this.store,
        readWithoutPrompt: this.backend.readWithoutPrompt?.bind(this.backend),
        logins: this.logins,
        launchRestore: this.launchRestore,
        isPrompting: () => this.prompting > 0,
        matches: this.matches,
        reconcile: async (id, q) => commit.requireVerifiedLogin(await this.reconcile(id, q)),
        identifyForLaunch: (current) => this.rewrittenLogins.identifyForLaunch(current),
        readNative: () => this.backend.read(),
        persistVerifiedLogin: () => this.logins.persistLastRead(),
        saveCurrentLogin: (v, c, replacing) => this.saveCurrentLogin(v, c, { replacing }),
        switchNative: this.switchNative,
        serialize: this.serialize
      },
      options
    )
  }

  private readonly switchNative = (
    selected: StoredAntigravityAccount,
    current: AntigravityNativeCredential | null,
    wrote?: () => void,
    beforeWrite?: () => void,
    onReadback?: () => () => void
  ) =>
    commit.writeAndVerifyAntigravitySelection(
      this.backend,
      selected,
      current,
      this.matches,
      this.logins,
      wrote,
      beforeWrite,
      onReadback
    )

  private matches = (account: StoredAntigravityAccount, current: AntigravityNativeCredential) =>
    stateHelpers.antigravityLoginMatches(account, current, this.backend.parse)

  /** `quiet`: what the caller already read without a prompt, so it isn't read twice. */
  private async reconcile(selectedId?: string, quiet?: loginView.AntigravityQuietRead) {
    const rewritesBefore = this.logins.rewrites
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
    if (this.logins.rewrites !== rewritesBefore) {
      this.logins.note(null, null)
      throw new Error('The native Antigravity account changed; refresh before retrying.')
    }
    const verified = Boolean(native.fingerprint && current)
    this.logins.note(verified ? native.fingerprint : null, current, native.createdAt)
    if (selectedId !== undefined) {
      const selected = vault.accounts.find((account) => account.id === selectedId)
      if (!selected) {
        throw new Error('Antigravity account was not found.')
      }
      this.usageReadDeps().parseCredential(selected.credentials)
    }
    await this.logins.syncReconciled(
      vault,
      Boolean(current && this.updateSnapshot(vault, current)),
      verified,
      selectedId === undefined,
      rewritesBefore
    )
    return { vault, current, fingerprint: verified ? native.fingerprint : null, identifiedByLookup }
  }

  private readonly updateSnapshot = (
    vault: AntigravityAccountVault,
    current: AntigravityNativeCredential
  ) =>
    vault.pendingAutomaticSelection
      ? commit.reconcilePendingAntigravitySelection(vault, current, this.usageReadDeps())
      : stateHelpers.refreshSavedAntigravityLogin(
          vault,
          current,
          (a) => this.matches(a, current),
          this.now()
        )

  private state = ({ vault, current }: commit.AntigravityAccountLogin): AntigravityAccountState =>
    this.summary(vault, current ? this.logins.view(vault, current) : null)

  private summary = (
    vault: AntigravityAccountVault,
    login: loginView.AntigravityLoginView | 'unread' | null
  ) =>
    stateHelpers.antigravityAccountState(
      orderedAntigravityVault(vault, this.accountSwitchingEnabled()),
      login,
      launch.restoresAtLaunch(this.launchRestore, vault, login),
      this.now()
    )

  private readonly serialize = <T>(operation: () => Promise<T>, mayPrompt = true): Promise<T> => {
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
