import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import {
  readAgentConfigText,
  writeAgentConfigIfUnchanged
} from '../../mcp-servers/agent-configs/agent-config-file-write'
import * as configStore from '../../codex/configuration/settings/managed-credential-store'
import { CodexManagedHomePath } from '../managed-homes/codex-managed-home-path'
import { ManagedCodexHomeTemporarilyUnavailableError as Unavailable } from '../managed-homes/host-codex-managed-home-ownership'
import { hasStoredCodexSubscription } from './managed-codex-auth-readiness'
import { codexKeyringEntry, NoSecretService } from './codex-linux-keyring'
import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { readCodexAuthIdentity } from './codex-auth-identity'

export const REAUTH_STAGING_DIR_NAME = '.orca-reauth-login'
export type LoginStore = 'file' | 'keyring'
const paths = new CodexManagedHomePath()

export async function codexStoreSetting(home: string) {
  const config = await readAgentConfigText(join(home, 'config.toml'))
  return configStore.configuredCredentialStore(config ?? '')
}

export function unavailable(error: unknown) {
  return error instanceof Unavailable ? error : new Unavailable(undefined, { cause: error })
}

// An account route must retain its owner even if a redirected root disappears mid-probe.
export async function resolveCodexLogin(
  candidate: string,
  accountId?: string,
  use: 'read' | 'launch' | 'fresh' | 'reauth' = 'read'
): Promise<{ store: LoginStore; entry?: string }> {
  if (process.platform !== 'linux') {
    return { store: 'file' }
  }
  const home = accountId ? await paths.readHostOwnership(candidate, accountId) : candidate
  if (!home) {
    throw new Unavailable()
  }
  const path = join(home, 'config.toml')
  const config = await readAgentConfigText(path)
  const configured = configStore.configuredCredentialStore(config ?? '')
  if (configured === 'file') {
    return { store: 'file' }
  }
  const fresh = use === 'fresh'
  let store: LoginStore = 'keyring'
  let entry: string | null
  try {
    entry = await codexKeyringEntry(
      home,
      fresh || (use === 'reauth' && configured === 'keyring') ? 'check' : 'read'
    )
  } catch (error) {
    if (configured !== 'auto' || !(error instanceof NoSecretService)) {
      throw fresh ? new Error('Linux keyring unavailable. Unlock it and retry sign-in.') : error
    }
    store = 'file'
    entry = null
  }
  if (entry === null && !fresh && configured === 'auto') {
    try {
      entry = await readFile(join(home, 'auth.json'), 'utf8')
      store = 'file'
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw unavailable(error)
      }
      if (use !== 'reauth') {
        throw error
      }
    }
  }
  if (entry !== null && !hasStoredCodexSubscription(entry)) {
    throw new Unavailable(`Incomplete Codex ${store} login.`)
  }
  if (config && configured === 'auto' && use !== 'read') {
    const pinned = configStore.withCredentialStore(config, store)
    if (
      !(await lstat(path)).isFile() ||
      !(await writeAgentConfigIfUnchanged(path, pinned, config))
    ) {
      throw new Unavailable('Codex configuration changed. Retry sign-in.')
    }
  } else if (use !== 'read' && (await codexStoreSetting(home)) !== configured) {
    throw new Unavailable('Codex credential store changed. Retry.')
  }
  if (store === 'keyring' && entry === null && (use === 'read' || use === 'launch')) {
    throw Object.assign(new Error('No Codex keyring login.'), { code: 'ENOENT' })
  }
  return { store, entry: entry ?? undefined }
}

export async function readCodexHomeAuth(home: string, accountId?: string) {
  const { store, entry } = await resolveCodexLogin(home, accountId)
  return { store, contents: entry ?? (await readFile(join(home, 'auth.json'), 'utf8')) }
}

export async function prepareAuthImport(
  auth: Awaited<ReturnType<typeof readCodexHomeAuth>>,
  home: string,
  store: LoginStore,
  staged: boolean
) {
  const { contents } = auth
  if (!hasStoredCodexSubscription(contents) || !readCodexAuthIdentity(contents)?.email) {
    throw new Error('Incomplete Codex subscription login.')
  }
  if ((staged || auth.store === 'keyring') && auth.store !== store) {
    throw new Error('Cannot change the Codex credential store during import.')
  }
  if (staged && store === 'keyring') {
    await codexKeyringEntry(join(home, REAUTH_STAGING_DIR_NAME), 'delete')
  }
  if ((await codexStoreSetting(home)) !== store) {
    throw new Error('Codex credential store changed. Retry sign-in.')
  }
}

/** A signed-out account stays selectable; an unreadable one does not. */
export async function checkSelectable(account: CodexManagedAccount) {
  try {
    await resolveCodexLogin(account.managedHomePath, account.id)
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  }
}

export async function checkKeyringRemoval(account: CodexManagedAccount) {
  if (process.platform === 'linux') {
    const home = await paths.readHostOwnership(account.managedHomePath, account.id)
    if (home && (await codexStoreSetting(home)) !== 'file') {
      await keyringSlots(home, 'check')
    }
  }
}

export async function keyringSlots(home: string, operation: 'delete' | 'check') {
  const slots = operation === 'check' ? [home] : [home, join(home, REAUTH_STAGING_DIR_NAME)]
  for (const path of slots) {
    try {
      await codexKeyringEntry(path, operation)
    } catch (error) {
      if (error instanceof NoSecretService) {
        return
      }
      if (operation === 'check') {
        throw new Error('Unlock the Linux keyring and retry Remove')
      }
      console.warn('[codex-accounts] Could not delete a managed Codex keyring item.')
    }
  }
}
