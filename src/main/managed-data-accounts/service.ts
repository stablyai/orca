import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { readFile, realpath } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { isFileMissing } from '#shared/errors/errno-code'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { writeSecureFile } from '../../shared/secure-storage/secure-file'
import type {
  ManagedDataAccountProvider,
  ManagedDataAccountsState
} from '../../shared/agent-accounts/managed-account-types'
import { captureDataAccountCredentials } from './credential-capture'
import { runProcess } from '@orca/process-host'
import { resolveCommandOnLocalPath } from '../command-path/command-path-resolver'
import { isProcessAlive } from '../daemon/endpoint/identity/daemon-process-inspection'
import { BACKGROUND_PROBE_NO_INSTALL_ENV } from '../lib/background-probe-no-install-env'
import { installedManagedAgentCommand } from '../managed-agent-cli/managed-agent-cli-registry'
import { ManagedDataAccountProfileRemoval, OPEN_CODE_FILES_IN_USE } from './profile-removal'
import { managedDataAccountStateSchema } from './managed-data-account-state'
import {
  captureManagedDataAccountOriginalEnvironment,
  restoreManagedDataAccountEnvironment
} from '../../shared/agent-launch/environment/managed-data-account-environment'

const MAX_INLINE_AUTH_BASELINES = 64
const MAX_INLINE_AUTH_BYTES = 64 * 1024

type InlineAuthBaseline = { value: string; selections: Set<string> }

export class ManagedDataAccountService {
  private removingOpenCodeId?: string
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

  openCodeProfileStatus(id: string) {
    return this.profileStatus('opencode', id)
  }

  profileStatus(
    provider: ManagedDataAccountProvider,
    id: string
  ): 'present' | 'removed' | 'unknown' {
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      return 'unknown'
    }
    const key = id.toLowerCase()
    if (provider === 'opencode' && this.removingOpenCodeId === key) {
      return 'unknown'
    }
    const path = join(this.root, provider, 'accounts.json')
    try {
      if (this.readState(path).accounts.some((account) => account.id.toLowerCase() === key)) {
        return 'present'
      }
    } catch {
      return 'unknown'
    }
    try {
      this.assertOwned(`${path}.${key}.rollback`)
      return 'unknown'
    } catch (error) {
      return isFileMissing(error) ? 'removed' : 'unknown'
    }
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
    beforeRemoval?: (id: string, integrations: string[]) => Promise<void>
  ): Promise<ManagedDataAccountsState> {
    return this.mutate(async () => {
      const state = this.list(provider)
      const account = state.accounts.find((entry) => entry.id === accountId)
      try {
        if (provider === 'opencode' && account) {
          this.removingOpenCodeId = account.id.toLowerCase()
          await beforeRemoval?.(this.removingOpenCodeId, account.integrations)
          await this.stopOpenCodeService(this.removingOpenCodeId)
        }
        return await this.profileRemoval.remove(
          provider,
          accountId,
          state,
          (next) => this.writeState(provider, next),
          (next) => this.notifyChanged(provider, next)
        )
      } finally {
        this.removingOpenCodeId = undefined
      }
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
      if (provider === 'opencode' && account.id.toLowerCase() === this.removingOpenCodeId) {
        continue
      }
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
    if (provider === 'opencode' && this.removingOpenCodeId === accountId.toLowerCase()) {
      throw new Error('OpenCode account removal in progress. Try again.')
    }
    const { directory } = this.requireAccount(provider, accountId, state)
    return this.profileEnvironment(provider, directory)
  }

  private profileEnvironment(provider: ManagedDataAccountProvider, directory: string) {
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

  private async stopOpenCodeService(id: string): Promise<void> {
    const directory = join(await realpath(this.root), 'opencode', id)
    const profile = this.profileEnvironment('opencode', directory)
    const file = join(profile.XDG_STATE_HOME, 'opencode', 'service.json')
    let confirmedPid: number | undefined
    try {
      const path = await realpath(file)
      const program =
        (await resolveCommandOnLocalPath('opencode2')) ??
        installedManagedAgentCommand('opencode2') ??
        (await resolveCommandOnLocalPath('opencode'))
      if (path !== file || !program) {
        return
      }
      const registration = await readFile(file, 'utf8')
      const { pid, url } = JSON.parse(registration)
      if (!Number.isSafeInteger(pid) || pid <= 0 || !isProcessAlive(pid)) {
        return
      }
      const env = { ...process.env, ...BACKGROUND_PROBE_NO_INSTALL_ENV, ...profile }
      const service = (action: string, timeoutMs: number) =>
        runProcess({ program, args: ['service', action], env, timeoutMs, maxOutputBytes: 1024 })
      // Status authenticates the registered service and checks its PID before stop can signal it.
      const status = await service('status', 5000)
      const verified = status.code === 0 && url !== 'stopped' && status.stdout.trim() === url
      if (verified && registration === (await readFile(file, 'utf8'))) {
        confirmedPid = pid
        await service('stop', 25000)
      }
    } catch {
      // A stale registration or missing CLI is not evidence that the folder is in use.
    }
    if (confirmedPid && isProcessAlive(confirmedPid)) {
      throw new Error(OPEN_CODE_FILES_IN_USE)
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
