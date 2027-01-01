import { join } from 'node:path'
import { isPlainRecord } from '#shared/validation/plain-record'
import { getSecretStore, type SecretStore } from '#shared/secure-storage/secret-store'
import { inCredentialFileOrder } from '../../credentials/credential-file-io'
import {
  isElectronSyncEncryptionAvailable,
  sealElectronSyncSecret,
  unsealElectronSyncSecret
} from '../../credentials/electron-sync-secret-sealing'
import {
  PLUGIN_STORAGE_KEY_LIMIT,
  PLUGIN_STORAGE_TOTAL_MAX_BYTES
} from '#shared/plugins/workers/plugin-host-api-storage-schemas'
import { pluginDataDir, PluginStoreFile } from './plugin-storage-store'

// SafeStorage vault writes fail without OS encryption; never fall back to plaintext.

type PersistedSecretsFile = {
  version: 1
  format: 'electron-safe-storage-v1'
  ciphertexts: Record<string, string>
}

export type PluginSecretsResult<T> = { ok: true; value: T } | { ok: false; error: string }

const UNREADABLE_VAULT_ERROR = 'secret vault exists but could not be read; refusing to overwrite it'

function isPersistedSecretsFile(parsed: unknown): parsed is PersistedSecretsFile {
  if (
    !isPlainRecord(parsed) ||
    parsed.version !== 1 ||
    parsed.format !== 'electron-safe-storage-v1' ||
    !isPlainRecord(parsed.ciphertexts)
  ) {
    return false
  }
  for (const key in parsed.ciphertexts) {
    if (Object.hasOwn(parsed.ciphertexts, key) && typeof parsed.ciphertexts[key] !== 'string') {
      return false
    }
  }
  return true
}

/** At-rest protection plugin secrets get; backs the `secrets.protection` host method. */
export function pluginSecretsProtection(store = getSecretStore()): 'os-keyring' | 'unavailable' {
  return store.describeSealing?.().kind === 'os-keychain' ? 'os-keyring' : 'unavailable'
}

export class PluginSecretsStore {
  private readonly file: PluginStoreFile<PersistedSecretsFile>
  private readonly filePath: string

  constructor(
    pluginsDataDir: string,
    qualifiedKey: string,
    private readonly scope: { assertActive(): void }
  ) {
    this.filePath = join(pluginDataDir(pluginsDataDir, qualifiedKey), 'secrets.json.enc')
    this.file = new PluginStoreFile(
      this.filePath,
      () => ({ version: 1, format: 'electron-safe-storage-v1', ciphertexts: {} }),
      isPersistedSecretsFile
    )
  }

  private inOrder<T>(run: (store: SecretStore) => Promise<T>): Promise<T> {
    const store = getSecretStore()
    // Local calls finish their file accesses synchronously, before returning to the host.
    if (!store.encryptStringAsync && !store.decryptStringAsync) {
      return run(store)
    }
    return inCredentialFileOrder(this.filePath, () => {
      this.scope.assertActive()
      return run(store)
    })
  }

  get(key: string): Promise<PluginSecretsResult<string | null>> {
    return this.inOrder<PluginSecretsResult<string | null>>(async (store) => {
      const file = this.file.read()
      if (!file) {
        return { ok: false, error: UNREADABLE_VAULT_ERROR }
      }
      const ciphertext = Object.hasOwn(file.ciphertexts, key) ? file.ciphertexts[key] : undefined
      if (typeof ciphertext !== 'string') {
        return { ok: true, value: null }
      }
      if (!isElectronSyncEncryptionAvailable(store)) {
        return { ok: false, error: 'OS-backed encryption is unavailable' }
      }
      try {
        const bytes = Buffer.from(ciphertext, 'base64')
        const value = store.decryptStringAsync
          ? await unsealElectronSyncSecret(bytes, store)
          : store.decryptString(bytes)
        return { ok: true, value }
      } catch {
        return { ok: false, error: 'failed to decrypt stored secret' }
      }
    })
  }

  set(key: string, value: string): Promise<PluginSecretsResult<true>> {
    return this.inOrder<PluginSecretsResult<true>>(async (store) => {
      if (!isElectronSyncEncryptionAvailable(store)) {
        return { ok: false, error: 'OS-backed encryption is unavailable; secret not stored' }
      }
      // Why: Linux basic_text seals with a built-in key, which is plaintext to anyone reading the file.
      if (pluginSecretsProtection(store) !== 'os-keyring') {
        return {
          ok: false,
          error:
            'OS keyring is unavailable (Linux basic_text backend); secret not stored. Install and unlock gnome-keyring or kwallet, then restart Orca.'
        }
      }
      const file = this.file.read()
      if (!file) {
        return { ok: false, error: UNREADABLE_VAULT_ERROR }
      }
      if (
        !Object.hasOwn(file.ciphertexts, key) &&
        Object.keys(file.ciphertexts).length >= PLUGIN_STORAGE_KEY_LIMIT
      ) {
        return {
          ok: false,
          error: `secret vault exceeds the ${PLUGIN_STORAGE_KEY_LIMIT}-key limit`
        }
      }
      const sealed = store.encryptStringAsync
        ? await sealElectronSyncSecret(value, store)
        : store.encryptString(value)
      this.scope.assertActive()
      file.ciphertexts[key] = sealed.toString('base64')
      const nextFile = JSON.stringify(file, null, 2)
      if (Buffer.byteLength(nextFile, 'utf8') > PLUGIN_STORAGE_TOTAL_MAX_BYTES) {
        return { ok: false, error: `secret vault exceeds ${PLUGIN_STORAGE_TOTAL_MAX_BYTES} bytes` }
      }
      this.file.write(nextFile)
      return { ok: true, value: true }
    })
  }

  delete(key: string): Promise<void> {
    return this.inOrder(async () => {
      const file = this.file.read()
      if (!file) {
        throw new Error(UNREADABLE_VAULT_ERROR)
      }
      if (Object.hasOwn(file.ciphertexts, key)) {
        delete file.ciphertexts[key]
        this.file.write(JSON.stringify(file, null, 2))
      }
    })
  }
}
