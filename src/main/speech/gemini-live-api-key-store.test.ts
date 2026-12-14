import type * as os from 'node:os'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import {
  clearGeminiLiveApiKey,
  getGeminiLiveApiKeyProtection,
  hasGeminiLiveApiKey,
  readGeminiLiveApiKey,
  saveGeminiLiveApiKey
} from './gemini-live-api-key-store'

let home: string
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof os>()),
  homedir: () => home
}))

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'orca-voice-key-'))
})
afterEach(async () => {
  _resetSecretStoreForTests()
  await rm(home, { recursive: true, force: true })
})

function unexpectedSyncAccess(): never {
  throw new Error('Unexpected synchronous key access')
}

it('refuses a weak keychain even when an encryption function is available', async () => {
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => 'basic_text',
    describeSealing: () => ({ kind: 'none', reason: 'basic_text' }),
    encryptString: unexpectedSyncAccess,
    decryptString: unexpectedSyncAccess
  })
  await expect(saveGeminiLiveApiKey('fixture')).rejects.toThrow('protected OS keychain')
  expect(await hasGeminiLiveApiKey()).toBe(false)
})

it('uses the async desktop seal and never falls back to a cached key after deletion', async () => {
  const ciphertext = Buffer.from([0, 6, 9, 12])
  const decrypt = vi.fn(async () => 'fixture')
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'os-keychain' }),
    encryptString: unexpectedSyncAccess,
    decryptString: unexpectedSyncAccess,
    encryptStringAsync: async () => ciphertext,
    decryptStringAsync: decrypt
  })
  await saveGeminiLiveApiKey('fixture')
  const actual = await readFile(join(home, '.orca', 'gemini-live-api-key.enc'))
  expect(actual.length).toBe(ciphertext.length)
  expect(actual.equals(ciphertext)).toBe(true)
  expect(await getGeminiLiveApiKeyProtection()).toBe('sealed')
  expect(decrypt).not.toHaveBeenCalled()
  expect(await readGeminiLiveApiKey()).toBe('fixture')
  expect(decrypt).toHaveBeenCalledWith(ciphertext, 'electron-sync')
  await clearGeminiLiveApiKey()
  await expect(readGeminiLiveApiKey()).rejects.toThrow('not configured')
})
