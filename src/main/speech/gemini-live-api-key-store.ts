import { readFile, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
import {
  credentialFileExists,
  inCredentialFileOrder,
  stageCredentialFile
} from '../credentials/credential-file-io'
import { readCredentialFileProtection } from '../credentials/credential-file-protection'

function keyPath(): string {
  return join(homedir(), '.orca', 'gemini-live-api-key.enc')
}

// This is a new credential. There are no legacy plaintext keys to import.
function protectedStore() {
  const store = getSecretStore()
  if (
    !store.isEncryptionAvailable('electron-sync') ||
    store.describeSealing?.().kind !== 'os-keychain' ||
    store.mockKeychain?.()
  ) {
    throw new Error('Gemini Live requires a protected OS keychain')
  }
  return store
}

// Reporting status must never request the user's keychain password.
export function hasGeminiLiveApiKey(): Promise<boolean> {
  const path = keyPath()
  return inCredentialFileOrder(path, () => credentialFileExists(path))
}

export function getGeminiLiveApiKeyProtection() {
  const path = keyPath()
  return inCredentialFileOrder(path, () => readCredentialFileProtection(path))
}

export function saveGeminiLiveApiKey(apiKey: string): Promise<void> {
  const path = keyPath()
  return inCredentialFileOrder(path, async () => {
    const key = typeof apiKey === 'string' ? apiKey.trim() : ''
    if (!key || key.length > 512 || /\s/.test(key)) {
      throw new Error('Invalid Gemini API key')
    }
    const store = protectedStore()
    const sealed = store.encryptStringAsync
      ? await store.encryptStringAsync(key, 'electron-sync')
      : store.encryptString(key)
    await stageCredentialFile(path, sealed, { createDirectory: true })
  })
}

// Read at call start. Another desktop process may have replaced or removed the key.
export function readGeminiLiveApiKey(): Promise<string> {
  const path = keyPath()
  return inCredentialFileOrder(path, async () => {
    if (!(await credentialFileExists(path))) {
      throw new Error('Gemini API key is not configured')
    }
    const store = protectedStore()
    try {
      const raw = await readFile(path)
      return store.decryptStringAsync
        ? await store.decryptStringAsync(raw, 'electron-sync')
        : store.decryptString(raw)
    } catch {
      throw new Error('Gemini API key could not be decrypted')
    }
  })
}

export function clearGeminiLiveApiKey(): Promise<void> {
  const path = keyPath()
  return inCredentialFileOrder(path, () => rm(path, { force: true }))
}
