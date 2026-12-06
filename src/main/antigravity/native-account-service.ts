import type {
  AntigravityAccountSetProxyResult,
  AntigravityAccountState
} from '../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { ResolvedAntigravityAccountProxy } from './antigravity-account-proxy-env'
import { orderedAntigravityVault, reorderAntigravityVault } from './native-account-order'
import { createVaultMutationLock, renameAntigravityVaultAccount } from './native-account-rename'
import {
  addCurrentAntigravityVaultAccount,
  parseAntigravityNativeCredential,
  readAntigravityAccountLaunchCredential,
  readSelectedAntigravityAccountProxy,
  setAntigravityVaultAccountProxy,
  syncRefreshedAntigravityAccountCredential,
  upsertIsolatedAntigravityAccountCredential
} from './native-account-service-isolated'
import type { AntigravityNativeCredential } from './native-credential-codec'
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
import {
  buildAntigravityServiceSummary,
  buildAntigravityUsageReadDeps,
  listAntigravityServiceAccounts,
  readAntigravityVaultSelection,
  reconcileAntigravityServiceState,
  removeAntigravityVaultAccount,
  selectAntigravityServiceAccount
} from './native-account-service-reconcile'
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

  /** Sets or clears a saved account's dedicated proxy atomically without prompting keychain. */
  readonly setAccountProxy = (
    id: string,
    proxyUrl: string | null,
    proxyBypassRules?: string | null
  ): Promise<AntigravityAccountSetProxyResult> =>
    this.withVaultWrite(() =>
      setAntigravityVaultAccountProxy(this.store, this.now, id, proxyUrl, proxyBypassRules)
    )

  /** Prompt-free vault lookup of one saved account for isolated launches and proxy checks. */
  readAccountLaunchCredential(accountId: string): Promise<{
    account: StoredAntigravityAccount
    proxy: ResolvedAntigravityAccountProxy | null
  } | null> {
    return readAntigravityAccountLaunchCredential(this.store, accountId)
  }

  /** Prompt-free vault lookup of the currently selected account's proxy (for PTY / legacy launches). */
  readSelectedAccountProxy(): Promise<{
    accountId: string
    proxy: ResolvedAntigravityAccountProxy | null
  } | null> {
    return readSelectedAntigravityAccountProxy(this.store)
  }

  /** Prompt-free vault lookup of all saved accounts (used to resolve hashed isolated profile dirs). */
  async readVaultAccounts(): Promise<{
    selectedAccountId: string | null
    accounts: StoredAntigravityAccount[]
  }> {
    const vault = await this.store.read()
    return { selectedAccountId: vault.selectedAccountId, accounts: vault.accounts }
  }

  /** Persists a strictly fresher refreshed token observed inside an account's isolated profile. */
  syncRefreshedAccountCredential(accountId: string, contents: string): Promise<boolean> {
    const parse = this.backend.parse ?? parseAntigravityNativeCredential
    return this.withVaultWrite(() =>
      syncRefreshedAntigravityAccountCredential(
        this.store,
        parse,
        (account, parsed) => this.matches(account, parsed),
        this.now,
        accountId,
        contents
      )
    )
  }

  /** Saves or updates a credential captured from an isolated `--login` staging flow without touching host native slots. */
  upsertIsolatedAccountCredential(input: {
    credential: AntigravityNativeCredential
    reauthAccountId?: string
    proxyUrl?: string | null
    proxyBypassRules?: string | null
  }): Promise<{ account: StoredAntigravityAccount; selectedFirst: boolean }> {
    return this.withVaultWrite(() =>
      upsertIsolatedAntigravityAccountCredential(
        this.store,
        (account, cred) => this.matches(account, cred),
        this.now,
        input
      )
    )
  }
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
      accountSwitchingEnabled
    )
  }

  /** Resolves once every account operation queued before it has finished. */
  settled(): Promise<void> {
    return this.serialize(async () => {}, false)
  }

  readonly automaticSelectionIdle = () =>
    Boolean(this.backend.automaticSelection) && !this.logins.briefAccessFailed && this.pending === 0

  readonly automaticSelectionReady = async () =>
    this.automaticSelectionIdle() &&
    (await this.backend.automaticSelection?.()) === true &&
    this.automaticSelectionIdle()

  /** Never reads a login whose read could raise a keychain dialog: such a login is named from
   *  the last read while its keychain item is unchanged, else listed as signed in but unread. */
  listAccounts(): Promise<AntigravityAccountState> {
    return listAntigravityServiceAccounts({
      ...this.opsContext(),
      prompting: this.prompting,
      accountSwitchingEnabled: this.accountSwitchingEnabled,
      launchRestore: this.launchRestore,
      orderVault: orderedAntigravityVault,
      projectState: loginView.antigravityAccountState,
      serialize: (operation, mayPrompt) => this.serialize(operation, mayPrompt)
    })
  }

  /** Reads only Orca's saved accounts, never agy's login, and waits on no other account work. */
  readSelection(): Promise<{ selectedAccountId: string | null; accountIds: string[] }> {
    return readAntigravityVaultSelection(
      this.store,
      this.accountSwitchingEnabled,
      orderedAntigravityVault
    )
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
    return buildAntigravityUsageReadDeps({
      store: this.store,
      withVaultWrite: this.withVaultWrite,
      backend: this.backend,
      logins: this.logins,
      accountSwitchingEnabled: this.accountSwitchingEnabled,
      matches: (account, current) => this.matches(account, current),
      syncRefreshedCredential: (accountId, contents) =>
        this.syncRefreshedAccountCredential(accountId, contents)
    })
  }

  /** Reads agy's login even where that may raise a keychain dialog; only for an explicit request. */
  readCurrentAccount(): Promise<AntigravityAccountState> {
    return this.serialize(async () => this.state(await this.reconcile()))
  }

  private opsContext() {
    return {
      store: this.store,
      backend: this.backend,
      logins: this.logins,
      rewrittenLogins: this.rewrittenLogins,
      now: this.now,
      matches: (account: StoredAntigravityAccount, current: AntigravityNativeCredential) =>
        this.matches(account, current),
      reconcile: (id?: string) => this.reconcile(id),
      usageReadDeps: () => this.usageReadDeps(),
      updateSnapshot: this.updateSnapshot.bind(this),
      stillIdle: () => this.pending === 1
    }
  }

  addCurrentAccount(options?: saved.AntigravityLoginSaveOptions): Promise<AntigravityAccountState> {
    return this.serialize(async () =>
      this.state(await addCurrentAntigravityVaultAccount(this.opsContext(), options))
    )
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
    return this.serialize(
      async () =>
        this.state(await selectAntigravityServiceAccount(id, switched, guard, this.opsContext())),
      !guard || process.platform === 'darwin'
    )
  }

  removeAccount(id: string): Promise<AntigravityAccountState> {
    return this.serialize(async () =>
      this.state(
        await removeAntigravityVaultAccount(
          this.store,
          () => this.reconcile(),
          (account, current) => this.matches(account, current),
          id
        )
      )
    )
  }

  /** `mayPrompt: false` (a chat start) never waits on a keychain dialog: it skips the restore while
   *  other account work runs, reads agy's login only briefly, and not again once that failed.
   *  Returns the selected account ('' when none) agy's login holds; null when `quiet` left it unread. */
  prepareForLaunch(options: { mayPrompt?: boolean; quiet?: boolean } = {}): Promise<string | null> {
    return prepareAntigravityLoginForLaunch(
      {
        ...this.opsContext(),
        readWithoutPrompt: this.backend.readWithoutPrompt?.bind(this.backend),
        launchRestore: this.launchRestore,
        isPrompting: () => this.prompting > 0,
        reconcile: (id, quiet) => this.reconcile(id, quiet).then(commit.requireVerifiedLogin),
        switchNative: (selected, current) =>
          commit.writeAndVerifyAntigravitySelection(
            this.backend,
            selected,
            current,
            this.matches.bind(this),
            this.logins
          ),
        serialize: (operation, mayPrompt) => this.serialize(operation, mayPrompt)
      },
      options
    )
  }

  private matches(account: StoredAntigravityAccount, current: AntigravityNativeCredential) {
    return loginView.antigravityLoginMatches(account, current, this.backend.parse)
  }

  /** `quiet`: what the caller already read without a prompt, so it isn't read twice. */
  private reconcile(selectedId?: string, quiet?: loginView.AntigravityQuietRead) {
    return reconcileAntigravityServiceState(this.opsContext(), selectedId, quiet)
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
    return buildAntigravityServiceSummary(
      vault,
      current ? this.logins.view(vault, current) : null,
      this.accountSwitchingEnabled,
      this.launchRestore,
      this.now(),
      orderedAntigravityVault,
      loginView.antigravityAccountState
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
