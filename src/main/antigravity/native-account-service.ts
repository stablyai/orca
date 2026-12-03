import { randomUUID } from 'node:crypto'
import type { AntigravityAccountState } from '../../shared/agent-accounts/antigravity/antigravity-account-types'
import {
  isCompleteProviderAccountOrder,
  normalizeProviderAccountOrder
} from '../../shared/agent-accounts/provider-account-order'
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
import {
  AntigravityLoginReader,
  antigravityAccountState,
  antigravityLoginMatches,
  refreshSavedAntigravityLogin,
  type AntigravityQuietRead
} from './native-account-login-view'
import {
  prepareAntigravityLoginForLaunch,
  type AntigravityLaunchRestore
} from './native-account-launch-restore'
import type { AntigravityUsageReadDeps } from './native-account-usage-reading'
import {
  commitAntigravityAccountSelection,
  type AntigravitySelectionGuard
} from './native-account-selection-commit'

export type { AntigravityLaunchRestore }

export type AntigravityCredentialBackend = {
  parse?(contents: string): AntigravityNativeCredential
  read(): Promise<AntigravityNativeCredential | null>
  write(contents: string, expected: string | null, beforeWrite?: () => void): Promise<void>
  /** The backend can commit without prompting, and honors beforeWrite at publication. */
  automaticSelection?: true
  /** Only where `read` can raise a keychain dialog (macOS): what Orca can learn without one. */
  readWithoutPrompt?(): Promise<AntigravityQuietRead>
}

export class AntigravityAccountService {
  private mutation: Promise<unknown> = Promise.resolve()
  private pending = 0
  // Queued or running operations that may wait on a keychain dialog.
  private prompting = 0
  private readonly logins: AntigravityLoginReader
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
    private readonly launchRestore?: AntigravityLaunchRestore
  ) {
    this.logins = new AntigravityLoginReader(backend, store, (account, login) =>
      this.matches(account, login)
    )
  }

  /** Resolves once every account operation queued before it has finished. */
  settled(): Promise<void> {
    return this.serialize(async () => {}, false)
  }

  automaticSelectionIdle(): boolean {
    return this.backend.automaticSelection === true && this.pending === 0
  }

  /** Never reads a login whose read could raise a keychain dialog: such a login is named from
   *  the last read while its keychain item is unchanged, else listed as signed in but unread. */
  async listAccounts(): Promise<AntigravityAccountState> {
    // Queued work may be waiting on a keychain dialog, which a keychain login lists without.
    const early = this.prompting > 0 ? await this.backend.readWithoutPrompt?.() : undefined
    return early && 'fingerprint' in early
      ? this.listKeychainLogin(early.fingerprint, false)
      : this.serialize(async () => {
          const quiet = await this.backend.readWithoutPrompt?.()
          return quiet && 'fingerprint' in quiet
            ? this.listKeychainLogin(quiet.fingerprint, true)
            : this.state(await this.reconcile(undefined, quiet))
        }, false)
  }

  private async listKeychainLogin(fingerprint: string, persist: boolean) {
    const vault = await this.store.read()
    const login = await this.logins.listed(vault, fingerprint, persist)
    return antigravityAccountState(vault, login, Boolean(this.launchRestore), this.now())
  }

  /** Reads only Orca's saved accounts, never agy's login, and waits on no other account work. */
  async readSelection(): Promise<{ selectedAccountId: string | null; accountIds: string[] }> {
    const vault = await this.store.read()
    return {
      selectedAccountId: vault.selectedAccountId,
      accountIds: vault.accounts.map((account) => account.id)
    }
  }

  reorderAccounts(accountIds: readonly string[]): Promise<void> {
    return this.serialize(async () => {
      const vault = await this.store.read()
      if (!isCompleteProviderAccountOrder(vault.accounts, accountIds)) {
        throw new Error('Saved Antigravity accounts changed. Refresh before reordering again.')
      }
      if (vault.accounts.some(({ id }, index) => id !== accountIds[index])) {
        vault.accounts = [...normalizeProviderAccountOrder(vault.accounts, accountIds)]
        await this.store.write(vault)
      }
    }, false)
  }

  /** Runs a prompt-free usage read/cache operation inside this service's non-prompting queue. */
  runPromptFreeUsageOp<T>(
    operation: (deps: AntigravityUsageReadDeps, persistVerified: boolean) => Promise<T>,
    duringPrompt: 'parallel' | 'skip' = 'skip'
  ): Promise<T | undefined> {
    if (this.prompting > 0) {
      if (duringPrompt === 'skip') {
        return Promise.resolve(undefined)
      }
      return operation(this.usageReadDeps(), false)
    }
    return this.serialize(() => operation(this.usageReadDeps(), true), false)
  }

  private usageReadDeps(): AntigravityUsageReadDeps {
    return {
      store: this.store,
      backend: this.backend,
      logins: this.logins,
      parseCredential: this.backend.parse ?? parseAntigravityNativeCredential,
      matches: (account, current) => this.matches(account, current)
    }
  }

  /** The saved account agy's login holds; only where reading it raises no dialog (Windows). */
  readLoginHolder(): Promise<string | null> {
    return this.serialize(async () => {
      const { vault, current } = await this.reconcile()
      return current ? this.logins.view(vault, current).accountId : null
    }, false)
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
      const existing = vault.accounts.find((entry) => this.matches(entry, current))
      if (existing) {
        if (await this.logins.savedAs(vault, existing.id, options?.replacing)) {
          await this.store.write(vault)
        }
        return this.state({ vault, current })
      }
      const identity = await this.rewrittenLogins.identifyToSave(current, options)
      if (!current.identity && (await this.backend.read())?.contents !== current.contents) {
        throw new Error('The native Antigravity account changed. Save the current account again.')
      }
      const identified = { ...current, identity }
      const latest = await this.store.read()
      if (!latest.accounts.some((entry) => this.matches(entry, identified))) {
        const timestamp = this.now()
        latest.accounts.push({
          id: randomUUID(),
          email: identity?.email ?? null,
          subject: identity?.subject ?? null,
          authMethod: current.authMethod,
          credentials: current.contents,
          createdAt: timestamp,
          updatedAt: timestamp
        })
      }
      this.updateSnapshot(latest, identified)
      const kept = latest.accounts.find((entry) => this.matches(entry, identified))
      await this.logins.savedAs(latest, kept?.id, options?.replacing)
      await this.store.write(latest)
      return this.state({ vault: latest, current: identified })
    })
  }

  /** `switched` hears a write of agy's login as soon as it lands, even if a check after it fails,
   *  with the selection it replaced (read in this serialized step, so each sees its own). */
  selectAccount(
    id: string,
    switched?: (previous: string | null) => void
  ): Promise<AntigravityAccountState> {
    return this.select(id, switched).then((selected) => {
      if (!selected) {
        throw new Error('Antigravity account selection did not complete.')
      }
      return selected
    })
  }

  selectAccountIfIdle(
    id: string,
    guard: AntigravitySelectionGuard,
    switched: (previous: string | null) => void
  ): Promise<AntigravityAccountState | undefined> | undefined {
    return this.automaticSelectionIdle() ? this.select(id, switched, guard) : undefined
  }

  private select(
    id: string,
    switched?: (previous: string | null) => void,
    guard?: AntigravitySelectionGuard
  ): Promise<AntigravityAccountState | undefined> {
    return this.serialize(async () => {
      const current = await this.reconcile(id, undefined, guard !== undefined)
      const selected = await commitAntigravityAccountSelection(id, current, switched, guard, {
        ...this.usageReadDeps(),
        now: this.now,
        stillIdle: () => this.pending === 1,
        switchNative: (account, login, wrote, beforeWrite) =>
          this.switchNative(account, login, wrote, beforeWrite),
        updateSnapshot: (vault, readback) => this.updateSnapshot(vault, readback)
      })
      return selected && this.state(selected)
    }, !guard)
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
      // Only Orca's snapshot goes; agy keeps its own login, so a removed selection must stop gating launches.
      if (vault.selectedAccountId === id) {
        vault.selectedAccountId = null
      }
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
        readWithoutPrompt: this.backend.readWithoutPrompt
          ? () => this.backend.readWithoutPrompt!()
          : undefined,
        logins: this.logins,
        launchRestore: this.launchRestore,
        isPrompting: () => this.prompting > 0,
        matches: (account, current) => this.matches(account, current),
        reconcile: (selectedId, quiet) => this.reconcile(selectedId, quiet),
        switchNative: (selected, current) => this.switchNative(selected, current),
        serialize: (operation, mayPrompt) => this.serialize(operation, mayPrompt)
      },
      options
    )
  }

  private async switchNative(
    selected: StoredAntigravityAccount,
    current: AntigravityNativeCredential | null,
    wrote?: () => void,
    beforeWrite?: () => void
  ) {
    const switching = !current || !this.matches(selected, current)
    if (switching) {
      await this.backend.write(selected.credentials, current?.contents ?? null, beforeWrite)
      wrote?.()
    }
    const { current: readback, fingerprint } = await this.logins.read()
    this.logins.note(fingerprint, readback)
    if (!readback || !this.matches(selected, readback)) {
      throw new Error(
        'Antigravity account switching could not be verified; refresh before retrying.'
      )
    }
    return { readback, switching }
  }

  private matches(
    account: StoredAntigravityAccount,
    current: AntigravityNativeCredential
  ): boolean {
    return antigravityLoginMatches(account, current, this.backend.parse)
  }

  /** `quiet`: what the caller already read without a prompt, so it isn't read twice. */
  private async reconcile(selectedId?: string, quiet?: AntigravityQuietRead, guarded = false) {
    const native = await this.logins.read(quiet)
    const current = guarded
      ? native.current
      : await this.rewrittenLogins.identify(
          native.current,
          (await this.store.read()).accounts,
          (account, login) => this.matches(account, login)
        )
    this.logins.note(native.fingerprint, current)
    // Re-read after native I/O so a delayed read never restores an older vault.
    const vault = await this.store.read()
    if (selectedId !== undefined) {
      const selected = vault.accounts.find((account) => account.id === selectedId)
      if (!selected) {
        throw new Error('Antigravity account was not found.')
      }
      const parseCredential = this.backend.parse ?? parseAntigravityNativeCredential
      parseCredential(selected.credentials)
    }
    if (!guarded && current && this.updateSnapshot(vault, current)) {
      await this.store.write(vault)
    }
    return { vault, current }
  }

  private updateSnapshot(vault: AntigravityAccountVault, current: AntigravityNativeCredential) {
    return refreshSavedAntigravityLogin(vault, current, (a) => this.matches(a, current), this.now())
  }

  private state({
    vault,
    current
  }: {
    vault: AntigravityAccountVault
    current: AntigravityNativeCredential | null
  }): AntigravityAccountState {
    const login = current ? this.logins.view(vault, current) : null
    return antigravityAccountState(vault, login, Boolean(this.launchRestore), this.now())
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
