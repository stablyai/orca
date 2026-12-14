import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { writeSecureFile } from '../../shared/secure-storage/secure-file'
import type {
  ManagedDataAccountProvider,
  ManagedDataAccountsState
} from '../../shared/agent-accounts/managed-account-types'
import { captureDataAccountCredentials } from './credential-capture'
import { ManagedDataAccountProfileRemoval } from './profile-removal'
import * as ocState from './managed-data-account-state'
import * as ocStore from './opencode-shared-store'

export class ManagedDataAccountService {
  private pending: Promise<unknown> = Promise.resolve()
  private readonly listeners = new Set<() => void>()
  private readonly inlineAuthBaselines = new Map<string, ocState.InlineAuthBaseline>()
  private readonly profileRemoval: ManagedDataAccountProfileRemoval

  constructor(
    private readonly root: string,
    removeDirectory?: (directory: string) => void | Promise<void>
  ) {
    this.profileRemoval = new ManagedDataAccountProfileRemoval(
      root,
      (path) => this.assertOwned(path),
      (contents) => ocState.managedDataAccountStateSchema.parse(JSON.parse(contents)),
      removeDirectory
    )
    for (const provider of ['opencode', 'devin'] as const) {
      void this.mutate(async () => {
        const state = this.list(provider)
        if (!state.accounts.length && !(await ocStore.pathExistsAsync(root))) {
          return
        }
        await this.profileRemoval.retry(provider, new Set(state.accounts.map((a) => a.id)), state)
        await ocState.reconcileSharedOpenCodeStartup(this.ocCallbacks(), provider, state)
      }).catch(() => {
        console.warn(
          '[managed-data-accounts] Could not read accounts for private directory cleanup.'
        )
      })
    }
  }

  list(provider: ManagedDataAccountProvider): ManagedDataAccountsState {
    const path = join(this.root, provider, 'accounts.json')
    if (!existsSync(path)) {
      return { accounts: [], activeAccountId: null }
    }
    return this.readState(path)
  }

  add(
    provider: ManagedDataAccountProvider,
    sourceDataHome: string,
    label: string
  ): Promise<ManagedDataAccountsState> {
    return this.mutate(async () => {
      const state = this.list(provider)
      if (state.accounts.length >= 64) {
        throw new Error('Managed account limit reached.')
      }
      const id = randomUUID()
      if (provider === 'opencode') {
        const shared = await ocState.addSharedOpenCodeAccount(
          this.ocCallbacks(),
          state,
          id,
          label,
          sourceDataHome
        )
        if (shared) {
          return shared
        }
      }
      const directory = join(this.root, provider, id)
      await mkdir(directory, { recursive: true, mode: 0o700 })
      this.assertOwned(directory)
      try {
        const integrations = await captureDataAccountCredentials(
          provider,
          sourceDataHome,
          join(directory, 'data')
        )
        return this.persist(provider, {
          accounts: [...state.accounts, { id, label, integrations, createdAt: Date.now() }],
          activeAccountId: id
        })
      } catch (error) {
        let registered = true
        try {
          registered = this.readState(join(this.root, provider, 'accounts.json')).accounts.some(
            (account) => account.id.toLowerCase() === id.toLowerCase()
          )
        } catch (metadataError) {
          if (
            metadataError instanceof Error &&
            'code' in metadataError &&
            metadataError.code === 'ENOENT'
          ) {
            registered = false
          }
          // Unreadable registry metadata cannot prove the profile is unregistered.
        }
        if (!registered) {
          await rm(directory, { recursive: true, force: true }).catch(() => {})
        }
        throw error
      }
    })
  }

  /** With `when`, selects only while it holds for the current selection, so a person's pick wins. */
  select(
    provider: ManagedDataAccountProvider,
    accountId: string | null,
    when?: (activeAccountId: string | null) => boolean
  ): Promise<ManagedDataAccountsState> {
    return this.mutate(async () => {
      const state = this.list(provider)
      const moves = when?.(state.activeAccountId) !== false
      const activeAccountId =
        accountId === null ? null : this.requireAccount(provider, accountId, state).id
      if (!moves) {
        return state
      }
      return provider === 'opencode' && activeAccountId !== null
        ? ocState.selectOrEnrollOpenCodeAccount(this.ocCallbacks(), state, activeAccountId, true)
        : this.persist(provider, { ...state, activeAccountId })
    })
  }

  ensureSharedOpenCodeReady() {
    return this.mutate(async () => {
      const state = this.list('opencode')
      const active = state.activeAccountId
      return active
        ? ocState.selectOrEnrollOpenCodeAccount(this.ocCallbacks(), state, active, false)
        : state
    })
  }

  /** Marks a profile signed out after a sign-in failed on it; no `at` clears the mark. */
  markSignedOut(provider: ManagedDataAccountProvider, id: string, at?: number): Promise<unknown> {
    return this.mutate(async () => {
      const state = this.list(provider)
      const accounts: ManagedDataAccountsState['accounts'] = state.accounts.map(
        ({ signedOutAt: prior, ...rest }) => {
          const signedOutAt = rest.id.toLowerCase() === id.toLowerCase() ? at : prior
          return signedOutAt === undefined ? rest : { ...rest, signedOutAt }
        }
      )
      const changed = accounts.some((a, i) => a.signedOutAt !== state.accounts[i]?.signedOutAt)
      return changed ? this.persist(provider, { ...state, accounts }) : state
    })
  }

  remove(
    provider: ManagedDataAccountProvider,
    accountId: string
  ): Promise<ManagedDataAccountsState> {
    return this.mutate(() =>
      this.profileRemoval.remove(
        provider,
        accountId,
        this.list(provider),
        (next) => this.writeState(provider, next),
        () => this.notifyChanged()
      )
    )
  }

  launchEnvironment(provider: ManagedDataAccountProvider): Record<string, string> {
    const { activeAccountId } = this.list(provider)
    return activeAccountId ? this.environmentForAccount(provider, activeAccountId) : {}
  }

  transcriptEnvironments(provider: ManagedDataAccountProvider): Record<string, string>[] {
    const state = this.list(provider)
    if (provider === 'opencode') {
      return ocState.openCodeTranscriptEnvironments(
        this.root,
        state,
        existsSync,
        (p) => this.assertOwned(p),
        (id) => this.environmentForAccount(provider, id, state)
      )
    }
    const selected = state.accounts.filter((account) => account.id === state.activeAccountId)
    const others = state.accounts.filter((account) => account.id !== state.activeAccountId)
    return [...selected, ...others].map((account) =>
      this.environmentForAccount(provider, account.id, state)
    )
  }

  captureOriginalEnvironment = (env: Record<string, string>, selected: Record<string, string>) =>
    ocState.captureInlineAuthBaseline(this.inlineAuthBaselines, env, selected)

  restoreOriginalEnvironment = (env: Record<string, string | undefined>) =>
    ocState.restoreInlineAuthBaseline(this.inlineAuthBaselines, env)

  clearInlineAuthBaselines(): void {
    this.inlineAuthBaselines.clear()
  }

  environmentForAccount(
    provider: ManagedDataAccountProvider,
    accountId: string,
    state = this.list(provider),
    options?: { legacy?: boolean }
  ): Record<string, string> {
    const { directory, shared } = this.requireAccount(provider, accountId, state, options?.legacy)
    return shared
      ? ocStore.sharedOpenCodeEnvironment(this.root)
      : ocStore.accountDataEnv(provider, directory)
  }

  private ocCallbacks = () => ({
    root: this.root,
    persist: (next: ManagedDataAccountsState) => this.persist('opencode', next)
  })

  onChanged(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private requireAccount(
    provider: ManagedDataAccountProvider,
    id: string,
    state = this.list(provider),
    preferLegacy = false
  ): { id: string; directory: string; shared: boolean } {
    const account = state.accounts.find((entry) => entry.id.toLowerCase() === id.toLowerCase())
    if (!account) {
      throw new Error('Managed account not found.')
    }
    const legacyDir = join(this.root, provider, account.id.toLowerCase())
    const shared =
      provider === 'opencode' &&
      ocStore.isSharedOpenCodeAccount(account) &&
      !(preferLegacy && existsSync(join(legacyDir, 'data')))
    const directory = shared ? ocStore.sharedOpenCodeDirectory(this.root) : legacyDir
    if (!shared || existsSync(directory)) {
      this.assertOwned(directory)
    }
    return { id: account.id, directory, shared }
  }

  private persist(
    provider: ManagedDataAccountProvider,
    state: ManagedDataAccountsState
  ): ManagedDataAccountsState {
    const checked = this.writeState(provider, state)
    this.notifyChanged()
    return checked
  }

  private readState(path: string): ManagedDataAccountsState {
    this.assertOwned(path)
    return ocState.managedDataAccountStateSchema.parse(JSON.parse(readFileSync(path, 'utf8')))
  }

  private writeState(
    provider: ManagedDataAccountProvider,
    state: ManagedDataAccountsState
  ): ManagedDataAccountsState {
    const checked = ocState.managedDataAccountStateSchema.parse(state)
    const path = join(this.root, provider, 'accounts.json')
    if (existsSync(path)) {
      this.assertOwned(path)
    }
    if (!writeSecureFile(path, JSON.stringify(checked), { durable: true })) {
      throw new Error('Could not restrict account metadata permissions.')
    }
    return checked
  }

  private notifyChanged = () => ocState.notifyAccountListeners(this.listeners)

  private assertOwned(path: string): void {
    if (
      lstatSync(this.root).isSymbolicLink() ||
      lstatSync(path).isSymbolicLink() ||
      !realpathSync(path).startsWith(realpathSync(this.root) + sep)
    ) {
      throw new Error('Managed account path is outside Orca account storage.')
    }
  }

  private mutate<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.pending.then(operation)
    this.pending = next.catch(() => {})
    return next
  }
}

let instance: { root: string; service: ManagedDataAccountService } | undefined
let shutdownHookInstalled = false

export function getManagedDataAccountService(): ManagedDataAccountService {
  const root = resolve(getAppEnvironment().getPath('userData'), 'managed-data-accounts')
  if (instance?.root !== root) {
    instance?.service.clearInlineAuthBaselines()
    instance = { root, service: new ManagedDataAccountService(root) }
  }
  if (!shutdownHookInstalled) {
    getAppEnvironment().onWillQuit(() => {
      instance?.service.clearInlineAuthBaselines()
      instance = undefined
    })
    shutdownHookInstalled = true
  }
  return instance.service
}
