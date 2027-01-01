import type { AntigravityAccountState } from '#shared/agent-accounts/antigravity/antigravity-account-types'
import { orderedAntigravityVault, reorderAntigravityVault } from './native-account-order'
import { createVaultMutationLock, renameAntigravityVaultAccount } from './native-account-rename'
import {
  parseAntigravityNativeCredential,
  type AntigravityNativeCredential
} from '../credentials/native-credential-codec'
import { nativeAccountSwitch } from './native-account-match'
import * as profiles from './native-account-profile'
import * as saved from './native-account-rewritten-login'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault,
  StoredAntigravityAccount
} from './native-account-store'
import * as loginView from './native-account-login-view'
import * as stateHelpers from './native-account-state'
import { forgetStrandedAgyLogin } from '../login/agy-stranded-login'
import { isRemovedLogin } from './native-account-removed-logins'
import * as launch from './native-account-launch-restore'
import type { AntigravityUsageReadDeps } from './native-account-usage-reading'
import * as commit from '../credentials/native-account-selection-commit'

export type { AntigravityLaunchRestore } from './native-account-launch-restore'
export type AntigravityCredentialBackend = profiles.ProfileBackend

export class AntigravityAccountService {
  // The same runtime can be read by List, live usage and a background target probe.
  readonly savedAccounts = { loaded: false }
  private mutation: Promise<unknown> = Promise.resolve()
  private pending = 0
  private selectionBlockers = 0
  // Queued or running operations that may wait on a keychain dialog.
  private prompting = 0
  // Usage reads of a saved login that agy may be renewing, and the account a switch is writing.
  private readonly savedReads = new Map<string, Promise<unknown>>()
  private readonly selecting = new Set<{ id: string | null }>()
  private readonly logins: loginView.AntigravityLoginReader
  // Private account operations always take the vault queue before the profile lock.
  private readonly withVaultWrite = createVaultMutationLock()
  /** Sets or clears a saved account's display name atomically without prompting. */
  readonly renameAccount = (id: string, displayName: string | null) =>
    this.withVaultWrite(() => renameAntigravityVaultAccount(this.store, id, displayName))
  /** agy rewrote its login itself, as Orca's sign-in has it do. */
  readonly forgetLogin = () => this.logins.forget()

  private readonly switchNative

  constructor(
    private readonly store: AntigravityAccountStore,
    private readonly backend: AntigravityCredentialBackend,
    private readonly now: () => number = Date.now,
    // Only the host's service restores at launch; absent, launches still refuse a moved login.
    private readonly launchRestore?: launch.AntigravityLaunchRestore,
    private readonly accountSwitchingEnabled = () => false,
    private readonly privateUserData?: string
  ) {
    this.logins = new loginView.AntigravityLoginReader(
      backend,
      store,
      this.resolveLogin,
      accountSwitchingEnabled,
      this.withVaultWrite,
      () => this.launchRestore?.signInHoldsLogin() ?? false,
      privateUserData ? this.importLogin : undefined
    )
    this.switchNative = nativeAccountSwitch(backend, this.logins, this.resolveLogin)
  }

  /** Resolves once every account operation queued before it has finished. */
  readonly settled = (): Promise<void> => this.serialize(async () => {}, false)

  // A second quota read can make an automatic selection appear busy before it commits.
  readonly serializeAutomaticSwitch = createVaultMutationLock()

  private readonly automaticSelection = commit.antigravityAutomaticSelectionGate(() => ({
    backend: this.backend,
    briefAccessFailed: this.logins.briefAccessFailed,
    pending: this.pendingFor
  }))
  readonly automaticSelectionBlock = async (kind?: commit.AntigravitySelectionKind) =>
    this.privateUserData ? null : this.automaticSelection.check(kind)
  private pendingFor = (kind?: commit.AntigravitySelectionKind) =>
    kind === 'terminal' ? this.selectionBlockers : this.pending

  /** Never reads a login whose read could raise a keychain dialog: such a login is named from
   *  the last read while its keychain item is unchanged, else listed as signed in but unread. */
  async listAccounts(): Promise<AntigravityAccountState> {
    if (this.privateUserData) {
      const state = this.summary(await this.store.read())
      return state.selectedAccountId === null ? this.withSystemDefault(state) : state
    }
    const listKeychain = async (fingerprint: string, persist: boolean, createdAt?: string) => {
      const vault = await this.store.read()
      return this.summary(vault, await this.logins.listed(vault, fingerprint, persist, createdAt))
    }
    // Queued work may be waiting on a keychain dialog, which a keychain login lists without.
    const early = this.prompting > 0 ? await this.backend.readWithoutPrompt?.() : undefined
    return early && 'fingerprint' in early
      ? listKeychain(early.fingerprint, false, early.createdAt)
      : this.serialize(
          async () => {
            const quiet = await this.backend.readWithoutPrompt?.()
            return quiet && 'fingerprint' in quiet
              ? listKeychain(quiet.fingerprint, true, quiet.createdAt)
              : this.state(await this.reconcile(undefined, quiet))
          },
          false,
          'nonblocking'
        )
  }

  get usesPrivateAccounts() {
    return !!this.privateUserData
  }

  profileLogin(accountId?: string) {
    const userDataDir = this.privateUserData
    if (!userDataDir) {
      return undefined
    }
    return {
      userDataDir,
      accountId,
      withVaultWrite: <T>(operation: (store: AntigravityAccountStore) => Promise<T>) =>
        this.withVaultWrite(() => operation(this.store))
    }
  }

  signInProfile = async (intent?: string, accountId?: string) =>
    this.privateUserData
      ? this.profileLogin(await profiles.chatSignInAccountId(this.store, intent, accountId))
      : undefined

  prepareProfile(id: string, purpose?: 'chat' | 'terminal') {
    const root = this.privateUserData
    if (!root) {
      throw new Error('Private Antigravity accounts are unavailable.')
    }
    return profiles.prepareAccountProfile(
      root,
      id,
      this.usageReadDeps(),
      this.now,
      purpose,
      (sync) => this.serialize(() => this.withVaultWrite(sync), purpose === undefined)
    )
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
    if (
      signal?.aborted ||
      (this.prompting > 0 && duringPrompt === 'skip' && !this.privateUserData)
    ) {
      return Promise.resolve(undefined)
    }
    if (this.prompting > 0) {
      return operation(this.usageReadDeps(), false)
    }
    return this.serialize(
      async () => (signal?.aborted ? undefined : operation(this.usageReadDeps(), true)),
      false,
      'nonblocking'
    )
  }

  /** Starts a read of a saved login agy may renew; null while a switch writes that login. */
  readSavedLogin<T>(id: string, read: () => Promise<T>): Promise<T> | null {
    // Launch follows the host selection, which can change while the restore is queued.
    for (const selection of this.selecting) {
      const target = selection.id ?? this.launchRestore?.current?.()
      if (target == null || target === id) {
        return null
      }
    }
    if (this.savedReads.has(id)) {
      return null
    }
    const run = Promise.resolve()
      .then(read)
      .finally(() => this.savedReads.delete(id))
    this.savedReads.set(id, run)
    return run
  }

  private async withSelection<T>(id: string | null, run: () => Promise<T>): Promise<T> {
    const selection = { id }
    this.selecting.add(selection)
    try {
      return await run()
    } finally {
      this.selecting.delete(selection)
    }
  }

  private usageReadDeps = () => ({
    privateUserData: this.privateUserData,
    savedAccounts: this.savedAccounts,
    store: this.store,
    withVaultWrite: this.withVaultWrite,
    backend: this.backend,
    logins: this.logins,
    accountSwitchingEnabled: this.accountSwitchingEnabled,
    parseCredential: this.backend.parse ?? parseAntigravityNativeCredential,
    resolveLogin: this.resolveLogin
  })

  private readonly importLogin = (
    vault: AntigravityAccountVault,
    current: AntigravityNativeCredential
  ) => {
    if (!current.refreshToken || !current.accessTokenExpiresAt) {
      return false
    }
    const row = profiles.computerLoginOwner(vault, current)
    if (!row || row.credentials === current.contents) {
      return false
    }
    const expiry = parseAntigravityNativeCredential(row.credentials).accessTokenExpiresAt
    if (!expiry || current.accessTokenExpiresAt <= expiry) {
      return false
    }
    row.credentials = current.contents
    row.updatedAt = Math.max(row.updatedAt + 1, this.now())
    delete row.signedOutAt
    return true
  }

  async withSystemDefault(state: AntigravityAccountState) {
    return this.privateUserData ? this.readComputerLogin(state) : state
  }

  private async readComputerLogin(
    listed?: AntigravityAccountState,
    answer?: Awaited<ReturnType<loginView.AntigravityLoginReader['readOnClick']>>
  ) {
    const read = profiles.systemLogin(this.store, this.backend, this.logins, this.now, answer)
    if (listed?.selectedAccountId) {
      const computer = await read.catch(() => undefined)
      return { ...listed, systemDefault: computer?.state.currentAccount }
    }
    const { vault, state } = await read
    const result = listed ?? this.summary(vault)
    const { currentAccount, activeAccountId } = state
    return {
      ...result,
      systemDefault: currentAccount,
      ...(result.selectedAccountId === null && { currentAccount, activeAccountId })
    }
  }

  /** Reads agy's login even where that may raise a keychain dialog; only for an explicit request. */
  readonly readCurrentAccount = async (): Promise<AntigravityAccountState> => {
    if (!this.privateUserData) {
      return this.serialize(async () => this.state(await this.reconcile()))
    }
    const answer = await this.logins.readOnClick()
    return this.serialize(
      () => this.withVaultWrite(() => this.readComputerLogin(undefined, answer)),
      false
    )
  }

  async addCurrentAccount(
    options?: saved.AntigravityLoginSaveOptions
  ): Promise<AntigravityAccountState> {
    if (this.privateUserData) {
      const answer = await this.logins.readOnClick()
      return this.serialize(async () => {
        const { current } = answer
        if (!current) {
          throw new Error('Sign in with agy on this execution host, then save the current account.')
        }
        const result = await this.saveCurrentLogin(
          await this.store.read(),
          current,
          options,
          async () => {
            await this.logins.checkClick(answer)
            this.logins.note(answer.fingerprint, current, answer.createdAt)
          }
        )
        if (!result.savedId) {
          throw new Error('The Antigravity login changed. Try saving it again.')
        }
        return this.withSystemDefault(this.summary(result.vault))
      }, false)
    }
    const add = async () => {
      const { vault, current } = await this.reconcile()
      if (!current) {
        throw new Error('Sign in with agy on this execution host, then save the current account.')
      }
      return this.state(
        options?.skipRemoved && isRemovedLogin(vault, current)
          ? { vault, current }
          : await this.saveCurrentLogin(vault, current, options)
      )
    }
    return this.serialize(() => launch.withSwitchWindow(this.launchRestore, null, add))
  }

  private saveCurrentLogin(
    vault: AntigravityAccountVault,
    current: AntigravityNativeCredential,
    options?: saved.AntigravityLoginSaveOptions,
    beforeSave?: () => Promise<void>
  ) {
    return saved.saveAntigravityLogin(vault, current, options, {
      ...this.usageReadDeps(),
      withVaultWrite: (operation) =>
        this.withVaultWrite(async () => {
          await beforeSave?.()
          return operation()
        }),
      now: this.now,
      updateSnapshot: this.updateSnapshot
    })
  }

  /** A switch overwrites agy's login, so one no saved account holds is saved first,
   *  unless the user removed it and a lingering agy wrote it back. */
  private readonly keepUnsavedLogin = async (
    login: commit.AntigravityAccountLogin
  ): Promise<AntigravityAccountVault> => {
    const { vault, current } = login
    const shown = this.state(login).currentAccount
    return !current ||
      !shown ||
      stateHelpers.antigravityLoginIsDead(shown) ||
      isRemovedLogin(vault, current)
      ? vault
      : (await this.saveCurrentLogin(vault, current, { keepUnidentified: true })).vault
  }

  /** `switched` hears a write of agy's login as soon as it lands, even if a check after it fails,
   *  with the selection it replaced (read in this serialized step, so each sees its own). */
  selectAccount(
    id: string | null,
    switched?: commit.AntigravityAccountSwitchedCallback,
    guard?: commit.AntigravitySelectionGuard
  ): Promise<AntigravityAccountState> {
    if (this.privateUserData) {
      const select = () =>
        profiles.selectPrivateAccount(this.store, id, switched, guard, this.accountSwitchingEnabled)
      return this.serialize(() => this.withVaultWrite(select).then(this.summary), false)
    }
    if (id === null) {
      return Promise.reject(new Error('Antigravity account was not found.'))
    }
    const runCommit = async () => {
      if (!guard && this.savedReads.has(id)) {
        await this.savedReads.get(id)?.catch(() => undefined)
      }
      const login = guard
        ? { vault: await this.store.read(), current: await this.backend.read() }
        : await this.reconcile(id)
      return this.state(
        await commit.commitAntigravityAccountSelection(id, login, switched, guard, {
          ...this.usageReadDeps(),
          stillIdle: () => this.pendingFor(guard?.kind) === 1,
          keepUnsavedLogin: this.keepUnsavedLogin,
          switchNative: this.switchNative,
          updateSnapshot: this.updateSnapshot,
          launchRestore: this.launchRestore
        })
      )
    }
    return this.withSelection(id, async () => {
      // Before the queue: a renewal's save needs that queue unless a person's operation is in it.
      if (guard && this.savedReads.has(id)) {
        await this.savedReads.get(id)?.catch(() => undefined)
      }
      const block = guard && this.automaticSelection.now(guard.kind)
      if (block) {
        return this.automaticSelection.rejection(block)
      }
      return this.serialize(
        () => (guard ? commit.runBriefKeychainSelection(this.logins, runCommit) : runCommit()),
        !guard || process.platform === 'darwin'
      )
    })
  }

  removeAccount(id: string): Promise<AntigravityAccountState> {
    const root = this.privateUserData
    if (root) {
      const remove = () => profiles.removePrivateAccount(root, id, this.store)
      // A chat waiting for the account queue may itself hold the session lock.
      return this.serialize(() => this.withVaultWrite(remove)).then(
        async ({ vault, removeCopies }) => {
          const state = this.summary(vault)
          await removeCopies().catch(() =>
            console.warn('[antigravity] Chat login cleanup deferred.')
          )
          return state
        }
      )
    }
    return this.serialize(async () => {
      const { vault: initial, current } = await this.reconcile()
      const account = stateHelpers.assertRemovable(initial, id, current, this.resolveLogin)
      // Forget only Orca's saved copy. agy's native login remains available as an unsaved login.
      const vault = await this.withVaultWrite(() =>
        stateHelpers.removeAntigravityVaultAccount(this.store, id, this.backend.parse)
      )
      if (process.platform === 'darwin') {
        try {
          await forgetStrandedAgyLogin(
            (this.backend.parse ?? parseAntigravityNativeCredential)(account.credentials)
          )
        } catch {
          console.warn('[antigravity] could not clear login recovery markers for a removed account')
        }
      }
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
        withLaunchSelection: (prepare) =>
          this.withSelection(null, async () => {
            if (this.savedReads.size > 0) {
              const { selectedAccountId } = await this.store.read()
              if (selectedAccountId) {
                await this.savedReads.get(selectedAccountId)?.catch(() => undefined)
              }
            }
            return prepare()
          }),
        readWithoutPrompt: this.backend.readWithoutPrompt?.bind(this.backend),
        logins: this.logins,
        launchRestore: this.launchRestore,
        isPrompting: () => this.prompting > 0,
        resolveLogin: this.resolveLogin,
        reconcile: async (id, quiet) =>
          commit.requireVerifiedLogin(await this.reconcile(id, quiet)),
        persistVerifiedLogin: () => this.logins.persistLastRead(),
        saveCurrentLogin: (vault, current, replacing) =>
          this.saveCurrentLogin(vault, current, { replacing }),
        switchNative: this.switchNative,
        serialize: this.serialize
      },
      options
    )
  }

  private readonly resolveLogin = (
    accounts: readonly StoredAntigravityAccount[],
    current: AntigravityNativeCredential
  ) => stateHelpers.resolveAntigravityLogin(accounts, current, this.backend.parse)

  /** `quiet`: what the caller already read without a prompt, so it isn't read twice. */
  private async reconcile(selectedId?: string, quiet?: loginView.AntigravityQuietRead) {
    const rewritesBefore = this.logins.rewrites
    const native = await this.logins.read(quiet)
    const vault = await this.store.read()
    const current = native.current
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
    const pending = vault.pendingManualSelection
    const holder = pending && current ? this.resolveLogin(vault.accounts, current) : null
    const reconciled = await this.logins.syncReconciled(
      vault,
      current && this.updateSnapshot(vault, current)
        ? (latest) => this.updateSnapshot(latest, current)
        : null,
      verified,
      selectedId === undefined || Boolean(pending),
      rewritesBefore,
      holder?.status === 'match' && holder.account.id === pending ? pending : null
    )
    return { vault: reconciled, current, fingerprint: verified ? native.fingerprint : null }
  }

  private readonly updateSnapshot = (
    vault: AntigravityAccountVault,
    current: AntigravityNativeCredential
  ) =>
    !this.privateUserData && vault.pendingAutomaticSelection
      ? commit.reconcilePendingAntigravitySelection(vault, current, this.usageReadDeps())
      : stateHelpers.refreshSavedAntigravityLogin(vault, current, this.resolveLogin, this.now())

  private state = ({ vault, current }: commit.AntigravityAccountLogin): AntigravityAccountState =>
    this.summary(vault, current ? this.logins.view(vault, current) : null)

  private summary = (
    vault: AntigravityAccountVault,
    login: loginView.AntigravityLoginView | 'unread' | null = profiles.privateAccountLogin(vault)
  ) => {
    this.savedAccounts.loaded = vault.accounts.length > 0
    const state = stateHelpers.antigravityAccountState(
      orderedAntigravityVault(vault, this.accountSwitchingEnabled()),
      login,
      launch.restoresAtLaunch(this.launchRestore, vault, login),
      this.now()
    )
    if (this.privateUserData) {
      state.signedOutAccountIds = vault.accounts
        .filter((row) => row.profileOwnerMismatch || (row.signedOutAt ?? -1) >= row.updatedAt)
        .map((row) => row.id)
    }
    return state
  }

  private readonly serialize = <T>(
    operation: () => Promise<T>,
    mayPrompt = true,
    selection: 'blocking' | 'nonblocking' = 'blocking'
  ): Promise<T> => {
    const prompts = Number(mayPrompt)
    const blocks = Number(selection === 'blocking')
    this.pending += 1
    this.selectionBlockers += blocks
    this.prompting += prompts
    const next = this.mutation.then(operation, operation).finally(() => {
      this.pending -= 1
      this.selectionBlockers -= blocks
      this.prompting -= prompts
    })
    this.mutation = next.catch(() => undefined)
    return next
  }
}
