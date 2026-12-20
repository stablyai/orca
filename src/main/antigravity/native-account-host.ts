import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { InFlightPromiseDedupe } from '../../shared/concurrency/in-flight-promise-dedupe'
import { agyProfileRoutingEnabled } from '../../shared/shell/launch/agents/agy-shell-function'
import { join } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import type { AntigravityAccountTarget } from '../../shared/agent-accounts/antigravity/antigravity-account-types'
import {
  createEncryptedAntigravityAccountStore,
  type AntigravityAccountStore,
  type AntigravityAccountVault
} from './native-account-store'
import { AGY_HOST_SELECTION } from './agy-account-selection'
import { credentialFileExists } from '../credentials/credential-file-io'
import { createAntigravityHostCredentialBackend } from './native-credential-backend'
import {
  createAntigravityWslCredentialBackend,
  createReadOnlyAntigravityWslCredentialBackend
} from './native-wsl-credentials'
import { resolveWslDefaultDistro } from '../wsl/discovery/wsl-default-distro'
import {
  AntigravityAccountService,
  type AntigravityCredentialBackend,
  type AntigravityLaunchRestore
} from './native-account-service'
import { antigravitySignInHoldsNativeLogin } from './antigravity-chat-sign-in'

const hostBackend = (home: string) => createAntigravityHostCredentialBackend(home)
export const readSystemAgyLogin = (home: string) => hostBackend(home).read()
let service: AntigravityAccountService | null = null
let driftSyncDirty = false
const guestReads = new Map<string, Promise<void>>()
const wslServices = new Map<string, AntigravityAccountService>()
let accountSwitchingEnabled = () => false

const rejectReadOnlyWslMutation = async (): Promise<never> => {
  throw new Error(
    'Antigravity account switching in WSL is unavailable with isolated Antigravity profiles.'
  )
}

class ReadOnlyWslAntigravityAccountService extends AntigravityAccountService {
  constructor(distro: string) {
    const backend = createReadOnlyAntigravityWslCredentialBackend(distro)
    const key = distro.trim().toLowerCase()
    const read = (signal?: AbortSignal) =>
      runKeyedSerializedOperation(guestReads, key, () => backend.read(signal))
    const readOnlyStore: AntigravityAccountStore = {
      read: async () => ({ accounts: [], selectedAccountId: null }),
      write: rejectReadOnlyWslMutation
    }
    super(readOnlyStore, { ...backend, read, readForUsage: read })
  }
  override readonly addCurrentAccount = rejectReadOnlyWslMutation
  override readonly selectAccount = rejectReadOnlyWslMutation
  override readonly removeAccount = rejectReadOnlyWslMutation
  override readonly renameAccount = rejectReadOnlyWslMutation
  override readonly reorderAccounts = rejectReadOnlyWslMutation
  override readonly prepareForLaunch = rejectReadOnlyWslMutation
  override readonly syncDriftingAccounts = async () => {}
}

export function setAntigravityAccountSwitchingEnabled(read: () => boolean): void {
  accountSwitchingEnabled = read
  void repairAgyHostPointer()
}

export function getAntigravityAccountVaultPath(wslDistro?: string): string {
  const root = join(getAppEnvironment().getPath('userData'), 'antigravity-accounts')
  // Each distro keeps its own saved accounts, matching its own agy login.
  return wslDistro
    ? join(root, `wsl-${encodeURIComponent(wslDistro.trim().toLowerCase())}`, 'vault')
    : join(root, 'vault')
}

function createService(
  backend: AntigravityCredentialBackend,
  vaultPath: string,
  host?: { launchRestore?: AntigravityLaunchRestore }
) {
  const store = createEncryptedAntigravityAccountStore(vaultPath, backend.parse)
  const launchRestore = host?.launchRestore
  return new AntigravityAccountService(
    // The host's chats launch on its selected account, so every read and write of it is noted.
    host ? notingSelection(store) : store,
    backend,
    undefined,
    launchRestore,
    () => accountSwitchingEnabled()
  )
}

function withDriftingAccounts(vault: AntigravityAccountVault): AntigravityAccountVault {
  const drifting = AGY_HOST_SELECTION.driftingAccountIdsFor(vault.selectedAccountId, vault.accounts)
  if (drifting.length > 0) {
    return { ...vault, driftingAccountIds: drifting }
  }
  const { driftingAccountIds: _, ...clean } = vault
  return vault.driftingAccountIds ? clean : vault
}

function notingSelection(store: AntigravityAccountStore): AntigravityAccountStore {
  return {
    read: async () => {
      const vault = await store.read()
      AGY_HOST_SELECTION.note(vault)
      return vault
    },
    write: async (vault) => {
      const next = withDriftingAccounts(vault)
      await store.write(next).catch((error: unknown) => {
        driftSyncDirty = true
        throw error
      })
      driftSyncDirty = false
      AGY_HOST_SELECTION.note(next)
    }
  }
}

// A chat start reads the selection before any account work did.
AGY_HOST_SELECTION.readWith(async () => {
  if (agyProfileRoutingEnabled()) {
    return repairAgyHostPointer()
  }
  if (await credentialFileExists(getAntigravityAccountVaultPath())) {
    await (await getAntigravityAccountService({ runtime: 'host' })).readSelection()
  } else {
    AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  }
})

async function resolveWslAccountDistro(wslDistro: string | null | undefined): Promise<string> {
  if (process.platform !== 'win32') {
    throw new Error('Antigravity accounts in a WSL distro are only available on Windows.')
  }
  const distro = wslDistro?.trim() || (await resolveWslDefaultDistro())
  if (typeof distro !== 'string' || !distro) {
    throw new Error('Orca could not determine the default WSL distro for Antigravity accounts.')
  }
  return distro
}

export async function getAntigravityAccountService(
  target: AntigravityAccountTarget
): Promise<AntigravityAccountService> {
  if (target.runtime === 'wsl') {
    const distro = await resolveWslAccountDistro(target.wslDistro)
    if (agyProfileRoutingEnabled()) {
      return new ReadOnlyWslAntigravityAccountService(distro)
    }
    const key = distro.toLowerCase()
    let wslService = wslServices.get(key)
    if (!wslService) {
      wslService = createService(
        createAntigravityWslCredentialBackend(distro),
        getAntigravityAccountVaultPath(distro)
      )
      wslServices.set(key, wslService)
    }
    return wslService
  }
  if (target.wslDistro) {
    throw new Error('An Antigravity host account target cannot name a WSL distro.')
  }
  if (agyProfileRoutingEnabled()) {
    const { profileService } = await import('./profiles/agy-profile-service')
    return profileService(hostBackend)
  }
  if (!service) {
    const syncDrift = () =>
      void service?.syncDriftingAccounts().then(
        () => {
          driftSyncDirty = false
        },
        (error: unknown) => {
          driftSyncDirty = true
          console.warn('[antigravity] failed to persist drifting accounts:', error)
        }
      )
    service = createService(
      hostBackend(getAppEnvironment().getPath('home')),
      getAntigravityAccountVaultPath(),
      {
        launchRestore: {
          signInHoldsLogin: antigravitySignInHoldsNativeLogin,
          mayHaveDrifted: AGY_HOST_SELECTION.mayHaveDrifted,
          driftGeneration: AGY_HOST_SELECTION.driftGeneration,
          beginSwitch: AGY_HOST_SELECTION.beginSwitch,
          driftingAccountIds: AGY_HOST_SELECTION.driftingAccountIdsFor,
          onLoginObserved: (id, at, opts) => {
            AGY_HOST_SELECTION.noteObservedLogin(id, at, opts)
            if (driftSyncDirty && opts?.sync !== false) {
              syncDrift()
            }
          }
        }
      }
    )
    AGY_HOST_SELECTION.onDriftingChanged(syncDrift)
  }
  return service
}
const repair = new InFlightPromiseDedupe<void>(0)
const restore = async () => (await import('./profiles/agy-profile-service')).recoverRetirements()
const warn = (e: unknown) => console.warn('Pointer repair failed', e)
export const repairAgyHostPointer = () =>
  agyProfileRoutingEnabled() ? repair.run('host', () => restore().catch(warn)) : undefined
