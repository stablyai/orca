import { join } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { AntigravityAccountTarget } from '#shared/agent-accounts/antigravity/antigravity-account-types'
import {
  createEncryptedAntigravityAccountStore,
  type AntigravityAccountStore,
  type AntigravityAccountVault
} from './native-account-store'
import { resolvePromptFreeLogin } from './native-account-usage-reading'
import { antigravityOAuthGrant } from './native-account-usage-schema'
import { AGY_HOST_SELECTION } from './agy-account-selection'
import { credentialFileExists } from '../../credentials/credential-file-io'
import { createAntigravityHostCredentialBackend } from '../credentials/native-credential-backend'
import { createAntigravityWslCredentialBackend } from '../credentials/native-wsl-credentials'
import { resolveWslDefaultDistro } from '../../wsl/discovery/wsl-default-distro'
import {
  AntigravityAccountService,
  type AntigravityCredentialBackend,
  type AntigravityLaunchRestore
} from './native-account-service'
import { antigravitySignInHoldsNativeLogin } from '../chat/antigravity-chat-sign-in'

let service: AntigravityAccountService | null = null
let driftSyncDirty = false
const wslServices = new Map<string, AntigravityAccountService>()
let accountSwitchingEnabled = () => false
let automaticSwitchingEnabled = () => false

export function setAntigravityAccountSwitchingEnabled(
  read: () => boolean,
  automatic = () => false
): void {
  accountSwitchingEnabled = read
  automaticSwitchingEnabled = automatic
}

// A quota hold compares the launch account with the selection, so both must name the same login.
export async function selectAgyLoginForAutomaticSwitching(
  host: AntigravityAccountService
): Promise<string> {
  if (!automaticSwitchingEnabled() || antigravitySignInHoldsNativeLogin()) {
    return ''
  }
  const id = await host.runPromptFreeUsageOp(async (deps) => {
    const vault = await deps.store.read()
    const { login, activeAccountId } = await resolvePromptFreeLogin(deps, vault, false)
    if (!activeAccountId || !login?.oauthGrant) {
      return
    }
    return deps.withVaultWrite?.(async () => {
      const latest = await deps.store.read()
      const account = latest.accounts.find((entry) => entry.id === activeAccountId)
      if (
        !automaticSwitchingEnabled() ||
        antigravitySignInHoldsNativeLogin() ||
        latest.pendingAutomaticSelection ||
        latest.pendingManualSelection ||
        latest.accounts.length < 2 ||
        !account ||
        account.updatedAt <= (account.signedOutAt ?? -1) ||
        antigravityOAuthGrant(deps.parseCredential(account.credentials)) !== login.oauthGrant
      ) {
        return
      }
      if (latest.selectedAccountId) {
        return latest.selectedAccountId === account.id ? account.id : undefined
      }
      await deps.store.write({ ...latest, selectedAccountId: account.id })
      return account.id
    })
  })
  return id ?? ''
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
      createAntigravityHostCredentialBackend(getAppEnvironment().getPath('home')),
      getAntigravityAccountVaultPath(),
      {
        launchRestore: {
          current: AGY_HOST_SELECTION.current,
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
