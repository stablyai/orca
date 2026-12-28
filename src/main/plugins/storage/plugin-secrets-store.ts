import { join } from 'node:path'
import { isPlainRecord } from '#shared/validation/plain-record'
import { guardedSafeStorage as safeStorage } from '../../host/safe-storage-availability'
import {
  assessSecretProtection,
  type SecretProtectionAssessment
} from '../../host/electron-secret-store'
import {
  PLUGIN_STORAGE_KEY_LIMIT,
  PLUGIN_STORAGE_TOTAL_MAX_BYTES
} from '../../../shared/plugins/workers/plugin-host-api-storage-schemas'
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
  return (
    isPlainRecord(parsed) &&
    parsed.version === 1 &&
    parsed.format === 'electron-safe-storage-v1' &&
    isPlainRecord(parsed.ciphertexts)
  )
}

function isNewerSecretsFile(parsed: unknown): boolean {
  return isPlainRecord(parsed) && typeof parsed.version === 'number' && parsed.version > 1
}

/** At-rest protection plugin secrets get; backs the `secrets.protection` host method. */
export function pluginSecretsProtection(): SecretProtectionAssessment {
  return assessSecretProtection()
}

export class PluginSecretsStore {
  private readonly file: PluginStoreFile<PersistedSecretsFile>

  constructor(pluginsDataDir: string, qualifiedKey: string) {
    this.file = new PluginStoreFile(
      join(pluginDataDir(pluginsDataDir, qualifiedKey), 'secrets.json.enc'),
      () => ({ version: 1, format: 'electron-safe-storage-v1', ciphertexts: {} }),
      isPersistedSecretsFile,
      isNewerSecretsFile
    )
  }

  get(key: string): PluginSecretsResult<string | null> {
    const file = this.file.read()?.held
    if (!file) {
      return { ok: false, error: UNREADABLE_VAULT_ERROR }
    }
    const ciphertext = file.ciphertexts[key]
    if (typeof ciphertext !== 'string') {
      return { ok: true, value: null }
    }
    if (!safeStorage.isEncryptionAvailable()) {
      return { ok: false, error: 'OS-backed encryption is unavailable' }
    }
    try {
      return { ok: true, value: safeStorage.decryptString(Buffer.from(ciphertext, 'base64')) }
    } catch {
      return { ok: false, error: 'failed to decrypt stored secret' }
    }
  }

  set(key: string, value: string): PluginSecretsResult<true> {
    if (!safeStorage.isEncryptionAvailable()) {
      return { ok: false, error: 'OS-backed encryption is unavailable; secret not stored' }
    }
    // Why: Linux basic_text seals with a built-in key, which is plaintext to anyone reading the file.
    if (pluginSecretsProtection().level === 'obfuscated') {
      return {
        ok: false,
        error:
          'OS keyring is unavailable (Linux basic_text backend); secret not stored. Install and unlock gnome-keyring or kwallet, then restart Orca.'
      }
    }
    const stored = this.file.read()
    if (!stored) {
      return { ok: false, error: UNREADABLE_VAULT_ERROR }
    }
    const file = stored.held
    if (
      !Object.hasOwn(file.ciphertexts, key) &&
      Object.keys(file.ciphertexts).length >= PLUGIN_STORAGE_KEY_LIMIT
    ) {
      return { ok: false, error: `secret vault exceeds the ${PLUGIN_STORAGE_KEY_LIMIT}-key limit` }
    }
    file.ciphertexts[key] = safeStorage.encryptString(value).toString('base64')
    const nextFile = JSON.stringify(file, null, 2)
    if (Buffer.byteLength(nextFile, 'utf8') > PLUGIN_STORAGE_TOTAL_MAX_BYTES) {
      return { ok: false, error: `secret vault exceeds ${PLUGIN_STORAGE_TOTAL_MAX_BYTES} bytes` }
    }
    if (!this.file.write(nextFile, stored.corrupt)) {
      return { ok: false, error: UNREADABLE_VAULT_ERROR }
    }
    return { ok: true, value: true }
  }

  delete(key: string): void {
    const file = this.file.read()?.held
    if (!file) {
      // Rewriting what we could not read would drop every other secret in the vault.
      return
    }
    if (Object.hasOwn(file.ciphertexts, key)) {
      delete file.ciphertexts[key]
      this.file.write(JSON.stringify(file, null, 2), false)
    }
  }
}
