import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  getSecretStore,
  hasSecretStore,
  setSecretStore,
  _resetSecretStoreForTests,
  type SecretStore
} from '../../shared/secure-storage/secret-store'
import { createKimiVault } from './vault'

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  return { ...fs, stat: vi.fn(fs.stat), readFile: vi.fn(fs.readFile) }
})

it.each(['EACCES', 'EPERM', 'EIO'])('propagates %s when checking the key file', async (code) => {
  const vault = createKimiVault('unreadable.enc')
  vi.mocked(stat).mockRejectedValueOnce(Object.assign(new Error(code), { code }))
  await expect(vault.read()).rejects.toMatchObject({ code })
})

it('treats a key removed during the read as missing even without a keychain', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kimi-vault-'))
  const path = join(dir, 'isolated.enc')
  await writeFile(path, 'cipher')
  const vault = createKimiVault(path)
  vi.mocked(readFile).mockRejectedValueOnce(Object.assign(new Error('Removed'), { code: 'ENOENT' }))
  await expect(vault.read()).resolves.toBeNull()
})

it('requires a strong keychain and preserves existing ciphertext on failure', async () => {
  const prior = hasSecretStore() ? getSecretStore() : null
  const path = join(await mkdtemp(join(tmpdir(), 'kimi-vault-')), 'isolated.enc')
  const vault = createKimiVault(path)
  const marker = 'FAKE_ONLY_BALANCE_KEY'
  let sealed = marker
  const fake: SecretStore = {
    isEncryptionAvailable: () => true,
    describeSealing: () => ({ kind: 'os-keychain' }),
    describeProtectionGap: () => null,
    encryptString: (value) => {
      sealed = value
      return Buffer.from('opaque-test-cipher')
    },
    decryptString: (input) => {
      if (input.toString() !== 'opaque-test-cipher') {
        throw new Error('Bad ciphertext')
      }
      return sealed
    }
  }
  try {
    for (const env of [
      { isEncryptionAvailable: () => false },
      { mockKeychain: () => true },
      { describeSealing: () => ({ kind: 'host-key' as const, warning: 'weak' }) }
    ]) {
      setSecretStore({ ...fake, ...env })
      await expect(vault.replace(marker)).rejects.toThrow('OS keychain required')
      expect(await vault.read()).toBeNull()
    }
    setSecretStore(fake)
    await vault.replace(marker)
    expect(await readFile(path, 'utf8')).toBe('opaque-test-cipher')
    expect(await vault.read()).toEqual({ key: marker, automatic: false, hidden: false })
    await vault.replace(marker, true)
    expect(await createKimiVault(path).read()).toEqual({
      key: marker,
      automatic: true,
      hidden: false
    })
    await vault.replace(marker, true, true)
    expect(await createKimiVault(path).read()).toEqual({
      key: marker,
      automatic: false,
      hidden: true
    })
    sealed = `v1:1\n${marker}`
    expect(await vault.read()).toEqual({ key: marker, automatic: true, hidden: undefined })
    sealed = marker
    expect((await vault.read())?.automatic).toBe(false)
    sealed = `v1:2\n${marker}`
    await expect(vault.read()).rejects.toThrow('Invalid stored credential')
    if (process.platform !== 'win32') {
      expect((await stat(path)).mode & 0o777).toBe(0o600)
    }
    setSecretStore({ ...fake, isEncryptionAvailable: () => false })
    await expect(vault.read()).rejects.toThrow('OS keychain required')
    await expect(vault.replace('next')).rejects.toThrow('OS keychain required')
    expect(await readFile(path, 'utf8')).toBe('opaque-test-cipher')
    await vault.replace(null)
    expect(await vault.read()).toBeNull()
  } finally {
    if (prior) {
      setSecretStore(prior)
    } else {
      _resetSecretStoreForTests()
    }
  }
})
