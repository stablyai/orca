import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { writeSecureFile } from '../../shared/secure-storage/secure-file'
import type {
  ManagedDataAccountProvider,
  ManagedDataAccountsState
} from '../../shared/agent-accounts/managed-account-types'
import { captureDataAccountCredentials } from './credential-capture'
import { ManagedDataAccountProfileRemoval } from './profile-removal'
import { managedDataAccountStateSchema } from './managed-data-account-state'
import {
  captureManagedDataAccountOriginalEnvironment,
  restoreManagedDataAccountEnvironment
} from '../../shared/agent-launch/environment/managed-data-account-environment'

const MAX_INLINE_AUTH_BASELINES = 64
const MAX_INLINE_AUTH_BYTES = 64 * 1024

type InlineAuthBaseline = { value: string; selections: Set<string> }

export class ManagedDataAccountService {
  private pending: Promise<unknown> = Promise.resolve()
  private readonly listeners = new Set<
    (provider: ManagedDataAccountProvider, state: ManagedDataAccountsState) => void
  >()
  private readonly inlineAuthBaselines = new Map<string, InlineAuthBaseline>()
  private readonly profileRemoval: ManagedDataAccountProfileRemoval

  constructor(
    private readonly root: string,
    removeDirectory?: (directory: string) => void | Promise<void>
  ) {
    this.profileRemoval = new ManagedDataAccountProfileRemoval(
      root,
      (path) => this.assertOwned(path),
      (contents) => managedDataAccountStateSchema.parse(JSON.parse(contents)),
      removeDirectory
    )
    if (existsSync(root)) {
      void this.mutate(async () => {
        const entries = (['opencode', 'devin', 'muse'] as const).flatMap((provider) => {
          try {
            return [[provider, new Set(this.list(provider).accounts.map((a) => a.id))] as const]
          } catch {
            console.warn(
              '[managed-data-accounts] Could not read accounts for private directory cleanup.'
            )
            return []
          }
        })
        await Promise.all(
          entries.map(([provider, registered]) => this.profileRemoval.retry(provider, registered))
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
    label: string,
    sourceConfigHome?: string
  ): Promise<ManagedDataAccountsState> {
    return this.mutate(async () => {
      const state = this.list(provider)
      if (state.accounts.length >= 64) {
        throw new Error('Managed account limit reached.')
      }
      const id = randomUUID()
      const directory = join(this.root, provider, id)
      mkdirSync(directory, { recursive: true, mode: 0o700 })
      this.assertOwned(directory)
      try {
        const integrations = await captureDataAccountCredentials(
          provider,
          sourceDataHome,
          join(directory, 'data'),
          provider === 'muse'
            ? {
                sourceConfigHome: sourceConfigHome ?? join(dirname(sourceDataHome), 'config'),
                destinationConfigHome: join(directory, 'config')
              }
            : undefined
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
          rmSync(directory, { recursive: true, force: true })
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
        accountId === null ? null : this.requireAccount(provider, accountId).id
      return moves ? this.persist(provider, { ...state, activeAccountId }) : state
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
    accountId: string,
    beforeRemoval?: (id: string) => Promise<void>
  ): Promise<ManagedDataAccountsState> {
    return this.mutate(async () => {
      if (beforeRemoval) {
        await beforeRemoval(accountId.toLowerCase())
      }
      return this.profileRemoval.remove(
        provider,
        accountId,
        this.list(provider),
        (next) => this.writeState(provider, next),
        (next) => this.notifyChanged(provider, next)
      )
    })
  }

  launchEnvironment(provider: ManagedDataAccountProvider): Record<string, string> {
    const { activeAccountId } = this.list(provider)
    return activeAccountId ? this.environmentForAccount(provider, activeAccountId) : {}
  }

  transcriptEnvironments(provider: ManagedDataAccountProvider): Record<string, string>[] {
    const state = this.list(provider)
    const selected = state.accounts.filter((account) => account.id === state.activeAccountId)
    const others = state.accounts.filter((account) => account.id !== state.activeAccountId)
    const environments: Record<string, string>[] = []
    for (const account of [...selected, ...others]) {
      try {
        environments.push(this.environmentForAccount(provider, account.id, state))
      } catch (error) {
        // One missing or invalid profile directory must not hide healthy accounts' transcripts.
        console.warn(
          '[managed-data-accounts] Skipping unavailable profile directory:',
          provider,
          account.id,
          error
        )
      }
    }
    return environments
  }

  captureOriginalEnvironment(
    environment: Record<string, string>,
    selected: Record<string, string>
  ): void {
    const isMuseOverride = selected.META_API_KEY === '' && Boolean(environment.META_API_KEY)
    const isOpenCodeOverride =
      selected.OPENCODE_AUTH_CONTENT === '' && Boolean(environment.OPENCODE_AUTH_CONTENT)
    const value = isMuseOverride
      ? environment.META_API_KEY
      : isOpenCodeOverride
        ? environment.OPENCODE_AUTH_CONTENT
        : undefined
    let reference: string | undefined
    if (value) {
      if (Buffer.byteLength(value, 'utf8') > MAX_INLINE_AUTH_BYTES) {
        throw new Error('Inline authentication exceeds the managed launch limit.')
      }
      const selection = JSON.stringify(
        isMuseOverride
          ? [selected.XDG_DATA_HOME, selected.XDG_CONFIG_HOME]
          : [selected.XDG_DATA_HOME, selected.XDG_STATE_HOME]
      )
      const existing = [...this.inlineAuthBaselines].find(([, entry]) => entry.value === value)
      if (existing) {
        const [id, entry] = existing
        if (
          !entry.selections.has(selection) &&
          entry.selections.size >= MAX_INLINE_AUTH_BASELINES
        ) {
          throw new Error('Managed inline authentication context limit reached.')
        }
        entry.selections.add(selection)
        reference = id
      } else {
        if (this.inlineAuthBaselines.size >= MAX_INLINE_AUTH_BASELINES) {
          throw new Error('Managed inline authentication baseline limit reached.')
        }
        reference = randomUUID()
        this.inlineAuthBaselines.set(reference, { value, selections: new Set([selection]) })
      }
    }
    captureManagedDataAccountOriginalEnvironment(environment, reference)
  }

  restoreOriginalEnvironment(environment: Record<string, string | undefined>): void {
    // Restoring copied references requires the original overlay captured by this service.
    const ownsOpenCodeSelection =
      environment.ORCA_DATA_ACCOUNT_PROVIDER === 'opencode' &&
      environment.OPENCODE_AUTH_CONTENT === '' &&
      environment.OPENCODE_DB === 'opencode.db' &&
      environment.XDG_DATA_HOME === environment.ORCA_DATA_ACCOUNT_DATA_HOME &&
      environment.XDG_STATE_HOME === environment.ORCA_DATA_ACCOUNT_STATE_HOME
    const ownsMuseSelection =
      environment.ORCA_DATA_ACCOUNT_PROVIDER === 'muse' &&
      environment.META_API_KEY === '' &&
      environment.TBH_CREDENTIAL_BACKEND === 'file' &&
      environment.XDG_DATA_HOME === environment.ORCA_DATA_ACCOUNT_DATA_HOME &&
      environment.XDG_CONFIG_HOME === environment.ORCA_DATA_ACCOUNT_CONFIG_HOME
    const selection = JSON.stringify(
      ownsMuseSelection
        ? [environment.ORCA_DATA_ACCOUNT_DATA_HOME, environment.ORCA_DATA_ACCOUNT_CONFIG_HOME]
        : [environment.ORCA_DATA_ACCOUNT_DATA_HOME, environment.ORCA_DATA_ACCOUNT_STATE_HOME]
    )
    const ownsSelection = ownsOpenCodeSelection || ownsMuseSelection
    restoreManagedDataAccountEnvironment(environment, true, (reference) => {
      const baseline = this.inlineAuthBaselines.get(reference)
      return ownsSelection && baseline?.selections.has(selection) ? baseline.value : undefined
    })
  }

  clearInlineAuthBaselines(): void {
    this.inlineAuthBaselines.clear()
  }

  environmentForAccount(
    provider: ManagedDataAccountProvider,
    accountId: string,
    state = this.list(provider)
  ): Record<string, string> {
    const { directory } = this.requireAccount(provider, accountId, state)
    const museConfigHome = provider === 'muse' ? join(directory, 'config') : undefined
    if (museConfigHome) {
      // Guard config subdirectories and settings.json so managed hook writes cannot follow symlinks outside storage.
      this.assertOwnedIfPresent(museConfigHome)
      this.assertOwnedIfPresent(join(museConfigHome, 'muse'))
      this.assertOwnedIfPresent(join(museConfigHome, 'muse', 'settings.json'))
    }
    return {
      XDG_DATA_HOME: join(directory, 'data'),
      XDG_STATE_HOME: join(directory, 'state'),
      ...(provider === 'opencode' ? { OPENCODE_DB: 'opencode.db', OPENCODE_AUTH_CONTENT: '' } : {}),
      ...(museConfigHome
        ? {
            XDG_CONFIG_HOME: museConfigHome,
            TBH_CREDENTIAL_BACKEND: 'file',
            META_API_KEY: ''
          }
        : {})
    }
  }

  onChanged(
    listener: (provider: ManagedDataAccountProvider, state: ManagedDataAccountsState) => void
  ): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private requireAccount(
    provider: ManagedDataAccountProvider,
    id: string,
    state = this.list(provider)
  ): { id: string; directory: string } {
    const account = state.accounts.find((entry) => entry.id.toLowerCase() === id.toLowerCase())
    if (!account) {
      throw new Error('Managed account not found.')
    }
    const directory = join(this.root, provider, account.id.toLowerCase())
    this.assertOwned(directory)
    return { id: account.id, directory }
  }

  private persist(
    provider: ManagedDataAccountProvider,
    state: ManagedDataAccountsState
  ): ManagedDataAccountsState {
    const checked = this.writeState(provider, state)
    this.notifyChanged(provider, checked)
    return checked
  }

  private readState(path: string): ManagedDataAccountsState {
    this.assertOwned(path)
    return managedDataAccountStateSchema.parse(JSON.parse(readFileSync(path, 'utf8')))
  }

  private writeState(
    provider: ManagedDataAccountProvider,
    state: ManagedDataAccountsState
  ): ManagedDataAccountsState {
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

  private notifyChanged(
    provider: ManagedDataAccountProvider,
    state: ManagedDataAccountsState
  ): void {
    for (const listener of this.listeners) {
      try {
        listener(provider, state)
      } catch {
        console.warn('[managed-data-accounts] Account change listener failed.')
      }
    }
  }

  private assertOwnedIfPresent(path: string): void {
    try {
      this.assertOwned(path)
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
    }
  }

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
