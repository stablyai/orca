import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { readNodeFileWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import { readCodexTopLevelString } from '../../codex/configuration/toml/config-toml-top-level-string'
import { ManagedCodexHomeTemporarilyUnavailableError } from '../managed-homes/host-codex-managed-home-ownership'
import { codexKeyringEntry, codexKeyringUser } from './codex-linux-keyring'

export async function codexCredentialStore(home: string): Promise<'file' | 'keyring' | 'auto'> {
  if (process.platform !== 'linux') {
    return 'file'
  }
  try {
    const { buffer } = await readNodeFileWithinLimit(join(home, 'config.toml'), 1024 * 1024, {
      regularFileOnly: true
    })
    const store = readCodexTopLevelString(
      buffer.toString('utf8').replace(/^\uFEFF/, ''),
      'cli_auth_credentials_store'
    )
    return store === 'keyring' || store === 'auto' ? store : 'file'
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return 'file'
    }
    // An unreadable configuration must not redirect a login into plaintext storage.
    throw new ManagedCodexHomeTemporarilyUnavailableError(
      'Cannot determine the Codex credential store.'
    )
  }
}

// Return null only when the file store is applicable. This keeps the quota gate, identity
// checks and fallback HTTP requests on the same login even when a stale file is present.
export async function readCodexKeyringAuth(home: string): Promise<string | null> {
  const store = await codexCredentialStore(home)
  if (store !== 'file') {
    // Only a definitive miss permits auto to try a file. A locked or unavailable keyring
    // must not silently select a stale fallback belonging to a different account.
    const contents = await codexKeyringEntry(codexKeyringUser(await realpath(home)), 'read')
    if (contents !== null) {
      try {
        JSON.parse(contents)
      } catch {
        throw new ManagedCodexHomeTemporarilyUnavailableError(
          'The Codex keyring entry is not valid JSON.'
        )
      }
      return contents
    }
    if (store === 'keyring') {
      throw Object.assign(new Error('No Codex login in the Linux keyring.'), { code: 'ENOENT' })
    }
  }
  return null
}

export async function readCodexHomeAuth(
  home: string,
  readFileAuth = (path: string) => readFile(path, 'utf8')
): Promise<{ contents: string; source: 'file' | 'keyring' }> {
  const contents = await readCodexKeyringAuth(home)
  return contents === null
    ? { contents: await readFileAuth(join(home, 'auth.json')), source: 'file' }
    : { contents, source: 'keyring' }
}
