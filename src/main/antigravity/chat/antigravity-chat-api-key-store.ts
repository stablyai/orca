// The Gemini API key a person pasted for Orca's Antigravity chat, sealed by the host's OS keyring.

import { mkdir, readFile, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getSecretStore } from '#shared/secure-storage/secret-store'
import { inCredentialFileOrder } from '../../credentials/credential-file-io'
import {
  isElectronSyncEncryptionAvailable,
  sealElectronSyncSecret,
  unsealElectronSyncSecret
} from '../../credentials/electron-sync-secret-sealing'
import { isSecretUnavailableError } from '../../credentials/protected-secret-async-cache'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { ANTIGRAVITY_CHAT_HOME_FOLDER } from './antigravity-chat-home'

const FILE = 'gemini-api-key.enc'

const keyPath = (): string => join(getProfileUserDataPath(), ANTIGRAVITY_CHAT_HOME_FOLDER, FILE)

/** Existence only, so status reads never ask the keychain to decrypt. */
export async function hasAntigravityChatApiKey(): Promise<boolean> {
  return inCredentialFileOrder(
    keyPath(),
    async () => (await stat(keyPath()).catch(() => null)) !== null
  )
}

/** Null when none is saved or it no longer decrypts, so the environment's key can serve instead. */
export async function readAntigravityChatApiKey(): Promise<string | null> {
  return inCredentialFileOrder(keyPath(), async () => {
    const sealed = await readFile(keyPath(), 'utf8').catch(() => null)
    if (!sealed) {
      return null
    }
    if (!isElectronSyncEncryptionAvailable()) {
      return null
    }
    try {
      return (await unsealElectronSyncSecret(Buffer.from(sealed, 'base64'))).trim() || null
    } catch (error) {
      if (isSecretUnavailableError(error)) {
        throw error
      }
      console.warn('[antigravity] saved Gemini API key could not be decrypted:', error)
      return null
    }
  })
}

export async function saveAntigravityChatApiKey(apiKey: string): Promise<void> {
  return inCredentialFileOrder(keyPath(), async () => {
    const trimmed = apiKey.trim()
    if (!trimmed) {
      throw new Error('Enter a Gemini API key.')
    }
    const store = getSecretStore()
    // Never write the key unsealed or weakly sealed; the environment variable remains the alternative.
    if (!isElectronSyncEncryptionAvailable(store) || store.describeProtectionGap() !== null) {
      const refusal = store.asyncProtection ? `${store.asyncProtection.describeRefusal()} ` : ''
      throw new Error(
        `This host can't encrypt saved keys. ${refusal}Set GEMINI_API_KEY in your shell or in Antigravity's environment variables instead.`
      )
    }
    const sealed = await sealElectronSyncSecret(trimmed, store)
    const path = keyPath()
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await writeFileDurable(durableWriteTempPath(path), path, sealed.toString('base64'), 0o600)
  })
}

export async function clearAntigravityChatApiKey(): Promise<void> {
  return inCredentialFileOrder(keyPath(), async () => {
    await rm(keyPath(), { force: true })
  })
}
