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
import { runOpenCodeSharedStoreInWorker } from '../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import { captureDataAccountCredentials } from './credential-capture'
import { ManagedDataAccountProfileRemoval } from './profile-removal'
import { managedDataAccountStateSchema } from './managed-data-account-state'
import * as ocStore from './opencode-shared-store'
import * as ocLife from './opencode-shared-store-lifecycle'

export class ManagedDataAccountService {
  private pending: Promise<unknown> = Promise.resolve()
  private readonly listeners = new Set<() => void>()
  private readonly inlineAuthBaselines = new Map<string, ocStore.InlineAuthBaseline>()
  private readonly snapshots = new Map<ManagedDataAccountProvider, ManagedDataAccountsState>()
  private readonly sharedOc: ocLife.OpenCodeSharedStore
  private rev = 0
  private readonly profileRemoval: ManagedDataAccountProfileRemoval

  constructor(
    private readonly root: string,
    removeDirectory?: (directory: string) => void | Promise<void>,
    runSharedStoreOp: ocStore.OpenCodeSharedStoreRunner = runOpenCodeSharedStoreInWorker
  ) {
    this.sharedOc = new ocLife.OpenCodeSharedStore({
      root,
      runOp: runSharedStoreOp,
      prepareRegistryWrite: (next) =>
        ocStore.prepareOpenCodeRegistryWrite(this.root, next, (p) => this.readRaw(p)),
      publish: (checked) => this.publish('opencode', checked),
      persist: (next) => this.persist('opencode', next)
    })
    this.profileRemoval = new ManagedDataAccountProfileRemoval(
      root,
      (path) => this.assertOwned(path),
      (contents) => managedDataAccountStateSchema.parse(JSON.parse(contents)),
      removeDirectory,
      runSharedStoreOp
    )
    void this.mutate(async () => {
      const entries = (['opencode', 'devin'] as const).map((p) => [p, this.list(p)] as const)
      for (const [provider, state] of entries) {
        this.snapshots.set(provider, state)
        await this.profileRemoval.retry(provider, new Set(state.accounts.map((a) => a.id)), state)
        if (provider === 'opencode') {
          await this.sharedOc.onStartup(state)
        }
      }
    }).catch(() => {
      console.warn('[managed-data-accounts] Could not read accounts for private directory cleanup.')
    })
  }

  get revision() {
    return this.rev
  }
  snapshot(provider: ManagedDataAccountProvider): ManagedDataAccountsState {
    const cached = this.snapshots.get(provider) ?? this.list(provider)
    return (this.snapshots.set(provider, cached), cached)
  }

  list(provider: ManagedDataAccountProvider): ManagedDataAccountsState {
    const path = join(this.root, provider, 'accounts.json')
    return existsSync(path) ? this.readState(path) : { accounts: [], activeAccountId: null }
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
        const shared = await this.sharedOc.add(state, id, label, sourceDataHome)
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
            (a) => a.id.toLowerCase() === id.toLowerCase()
          )
        } catch (e) {
          if (e instanceof Error && 'code' in e && e.code === 'ENOENT') {
            registered = false
          }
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
        ? this.sharedOc.selectOrEnroll(state, activeAccountId, true)
        : this.persist(provider, { ...state, activeAccountId })
    })
  }

  ensureSharedOpenCodeReady = () =>
    this.mutate(() => this.sharedOc.ensureReady(this.list('opencode')))

  reserveOpenCodeStore = (mode: 'shared' | 'legacy', accountId?: string) =>
    this.mutate(() => this.sharedOc.reserve(mode, accountId, () => this.list('opencode')))

  /** Marks a profile signed out after a sign-in failed on it; no `at` clears the mark. */
  markSignedOut(provider: ManagedDataAccountProvider, id: string, at?: number): Promise<unknown> {
    return this.mutate(async () => {
      const state = this.list(provider)
      const accounts: ManagedDataAccountsState['accounts'] = state.accounts.map(
        ({ signedOutAt: p, ...r }) => {
          const signedOutAt = r.id.toLowerCase() === id.toLowerCase() ? at : p
          return signedOutAt === undefined ? r : { ...r, signedOutAt }
        }
      )
      return accounts.some((a, i) => a.signedOutAt !== state.accounts[i]?.signedOutAt)
        ? this.persist(provider, { ...state, accounts })
        : state
    })
  }

  remove(provider: ManagedDataAccountProvider, accountId: string) {
    const onRemoved = () => (this.snapshots.delete(provider), (this.rev += 1), this.notifyChanged())
    return this.mutate(() =>
      this.profileRemoval.remove(
        provider,
        accountId,
        this.list(provider),
        (next) => this.writeState(provider, next),
        onRemoved
      )
    )
  }

  launchEnvironment = (provider: ManagedDataAccountProvider): Record<string, string> => {
    const { activeAccountId } = this.list(provider)
    return activeAccountId ? this.environmentForAccount(provider, activeAccountId) : {}
  }

  transcriptEnvironments(provider: ManagedDataAccountProvider): Record<string, string>[] {
    const state = this.list(provider)
    const fn =
      provider === 'opencode'
        ? ocStore.openCodeTranscriptEnvironments
        : ocStore.devinTranscriptEnvironments
    return fn(
      this.root,
      state,
      this.hasPath,
      (p) => this.assertOwned(p),
      (id) => this.environmentForAccount(provider, id, state, { legacy: provider === 'devin' })
    )
  }

  captureOriginalEnvironment = (env: Record<string, string>, selected: Record<string, string>) =>
    ocStore.captureInlineAuthBaseline(this.inlineAuthBaselines, env, selected)

  restoreOriginalEnvironment = (env: Record<string, string | undefined>) =>
    ocStore.restoreInlineAuthBaseline(this.inlineAuthBaselines, env)

  clearInlineAuthBaselines = () => this.inlineAuthBaselines.clear()

  environmentForAccount(
    provider: ManagedDataAccountProvider,
    accountId: string,
    state = this.list(provider),
    options?: { legacy?: boolean }
  ): Record<string, string> {
    const { directory, shared } = this.requireAccount(provider, accountId, state, options?.legacy)
    if (shared) {
      return ocStore.sharedOpenCodeEnvironment(this.root)
    }
    return {
      ...ocStore.accountDataEnv(provider, directory),
      ...(provider === 'devin' && !options?.legacy
        ? {
            DEVIN_SESSIONS_DIR: ocStore.ownedSharedDevinSessionsDir(this.root, this.hasPath, (p) =>
              this.assertOwned(p)
            )
          }
        : {})
    }
  }

  onChanged = (listener: () => void): (() => void) => (
    this.listeners.add(listener),
    () => this.listeners.delete(listener)
  )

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

  private publish = (provider: ManagedDataAccountProvider, checked: ManagedDataAccountsState) => (
    this.snapshots.set(provider, checked),
    (this.rev += 1),
    this.notifyChanged(),
    checked
  )

  private persist = (p: ManagedDataAccountProvider, s: ManagedDataAccountsState) =>
    this.publish(p, this.writeState(p, s))

  private readRaw = (path: string) => (this.assertOwned(path), readFileSync(path, 'utf8'))

  private readState = (path: string) =>
    managedDataAccountStateSchema.parse(JSON.parse(this.readRaw(path)))

  private writeState(provider: ManagedDataAccountProvider, state: ManagedDataAccountsState) {
    const checked = managedDataAccountStateSchema.parse(state)
    const path = join(this.root, provider, 'accounts.json')
    if (existsSync(path)) {
      this.assertOwned(path)
    }
    if (!writeSecureFile(path, JSON.stringify(checked), { durable: true })) {
      throw new Error('Could not restrict account metadata permissions.')
    }
    return checked
  }

  private notifyChanged = () => ocStore.notifyAccountListeners(this.listeners)

  private hasPath = (path: string) => existsSync(path)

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
