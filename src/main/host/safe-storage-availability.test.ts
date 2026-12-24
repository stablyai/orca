import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import { createEncryptedAntigravityAccountStore } from '../antigravity/native-account-store'
import { createDesktopSecretsHost } from './desktop-secrets-host'
import { ElectronSecretStore } from './electron-secret-store'
import { guardedSafeStorage } from './safe-storage-availability'

const keychain = vi.hoisted(() => ({ readable: false, seals: 0 }))

vi.mock('electron', () => ({
  app: { getName: () => 'Orca', commandLine: { hasSwitch: () => false } },
  safeStorage: {
    isEncryptionAvailable: () => keychain.readable,
    // Electron 45 answers true whether or not macOS released the key.
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (plainText: string) => {
      if (!keychain.readable) {
        throw new Error('Error while encrypting the text')
      }
      keychain.seals++
      return Buffer.from(`v10${plainText}`)
    },
    decryptStringAsync: async (cipher: Buffer) => {
      if (!keychain.readable) {
        throw new Error('safeStorage.decryptStringAsync is temporarily unavailable')
      }
      return { result: cipher.toString().slice(3), shouldReEncrypt: false }
    }
  }
}))

let dir: string | null = null

afterEach(async () => {
  vi.restoreAllMocks()
  _resetSecretStoreForTests()
  if (dir) {
    await rm(dir, { recursive: true, force: true })
  }
})

it('reports an unreadable keychain key as unavailable, keeps the vault, and rechecks until it works', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  setSecretStore(new ElectronSecretStore())
  dir = await mkdtemp(join(tmpdir(), 'orca-safe-storage-'))
  const vaultPath = join(dir, 'vault')
  await writeFile(vaultPath, 'v10sealed-accounts', { mode: 0o600 })

  expect(await guardedSafeStorage.isAsyncEncryptionAvailable()).toBe(false)
  expect(await guardedSafeStorage.isStrictAsyncEncryptionAvailable()).toBe(false)
  expect((await createDesktopSecretsHost().status()).encryptionAvailable).toBe(false)
  await expect(createEncryptedAntigravityAccountStore(vaultPath).read()).rejects.toThrow(
    /^Protected secret storage is unavailable; .*"Orca Safe Storage".*Do not delete the item/
  )
  expect(await readFile(vaultPath, 'utf8')).toBe('v10sealed-accounts')

  keychain.readable = true
  expect(await guardedSafeStorage.isStrictAsyncEncryptionAvailable()).toBe(true)
  expect(await guardedSafeStorage.isAsyncEncryptionAvailable()).toBe(true)
  expect(keychain.seals).toBe(1)
})
