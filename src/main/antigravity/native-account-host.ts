import { join } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import type { AntigravityAccountTarget } from '../../shared/agent-accounts/antigravity/antigravity-account-types'
import {
  createEncryptedAntigravityAccountStore,
  type AntigravityAccountStore
} from './native-account-store'
import { AGY_HOST_SELECTION } from './agy-account-selection'
import { credentialFileExists } from '../credentials/credential-file-io'
import { createAntigravityHostCredentialBackend } from './native-credential-backend'
import { resolveWslDefaultDistro } from '../wsl/discovery/wsl-default-distro'
import type {
  AntigravityAccountService,
  AntigravityCredentialBackend,
  AntigravityLaunchRestore
} from './native-account-service'
import { antigravitySignInHoldsNativeLogin } from './antigravity-chat-sign-in'

// Promises, so concurrent first reads share one service while its module loads on demand.
let service: Promise<AntigravityAccountService> | null = null
const wslServices = new Map<string, Promise<AntigravityAccountService>>()
let accountSwitchingEnabled = () => false

export function setAntigravityAccountSwitchingEnabled(read: () => boolean): void {
  accountSwitchingEnabled = read
}

export function getAntigravityAccountVaultPath(wslDistro?: string): string {
  const root = join(getAppEnvironment().getPath('userData'), 'antigravity-accounts')
  // Each distro keeps its own saved accounts, matching its own agy login.
  return wslDistro
    ? join(root, `wsl-${encodeURIComponent(wslDistro.trim().toLowerCase())}`, 'vault')
    : join(root, 'vault')
}

async function createService(
  backend: AntigravityCredentialBackend,
  vaultPath: string,
  host?: { launchRestore?: AntigravityLaunchRestore }
): Promise<AntigravityAccountService> {
  const { AntigravityAccountService } = await import('./native-account-service')
  const store = createEncryptedAntigravityAccountStore(vaultPath, backend.parse)
  const launchRestore = host?.launchRestore
  return new AntigravityAccountService(
    // The host's chats launch on its selected account, so every read and write of it is noted.
    host ? notingSelection(store) : store,
    backend,
    undefined,
    undefined,
    launchRestore,
    () => accountSwitchingEnabled()
  )
}

function notingSelection(store: AntigravityAccountStore): AntigravityAccountStore {
  return {
    read: async () => {
      const vault = await store.read()
      AGY_HOST_SELECTION.note(vault)
      return vault
    },
    write: async (vault) => {
      await store.write(vault)
      AGY_HOST_SELECTION.note(vault)
    }
  }
}

// A chat start reads the selection before any account work did.
AGY_HOST_SELECTION.readWith(async () => {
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
    const key = distro.toLowerCase()
    let wslService = wslServices.get(key)
    if (!wslService) {
      wslService = import('./native-wsl-credentials').then(
        ({ createAntigravityWslCredentialBackend }) =>
          createService(
            createAntigravityWslCredentialBackend(distro),
            getAntigravityAccountVaultPath(distro)
          )
      )
      const pending = wslService
      wslServices.set(key, pending)
      pending.catch(() => {
        if (wslServices.get(key) === pending) {
          wslServices.delete(key)
        }
      })
    }
    return wslService
  }
  if (target.wslDistro) {
    throw new Error('An Antigravity host account target cannot name a WSL distro.')
  }
  if (!service) {
    const pending = createService(
      createAntigravityHostCredentialBackend(getAppEnvironment().getPath('home')),
      getAntigravityAccountVaultPath(),
      { launchRestore: { signInHoldsLogin: antigravitySignInHoldsNativeLogin } }
    )
    service = pending
    pending.catch(() => {
      if (service === pending) {
        service = null
      }
    })
  }
  return service
}
