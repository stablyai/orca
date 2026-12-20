import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  _resetRequireOsBackedCredentialProtectionForTests,
  setRequireOsBackedCredentialProtectionResolver
} from '../../shared/secure-storage/credential-protection-requirement'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import { createEncryptedAntigravityAccountStore } from './native-account-store'
import { harness } from './native-account-test-fixtures'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-agy-vault-requirement-test-'))
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'os-keychain' }),
    encryptString: (value) => Buffer.from(`sealed:${Buffer.from(value).toString('base64')}`),
    decryptString: (value) => {
      if (!value.toString().startsWith('sealed:')) {
        throw new Error('synthetic decrypt failure')
      }
      return Buffer.from(value.toString().slice(7), 'base64').toString()
    }
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
  _resetRequireOsBackedCredentialProtectionForTests()
  _resetSecretStoreForTests()
})

describe('Antigravity vault OS-backed credential requirement', () => {
  it('refuses a mock keychain only when OS-backed protection is required', async () => {
    const h = harness()
    await h.service.addCurrentAccount()
    const path = join(dir, 'vault')
    await createEncryptedAntigravityAccountStore(path).write(h.getVault())
    const before = readFileSync(path)
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      describeSealing: () => ({ kind: 'os-keychain' }),
      mockKeychain: () => true,
      encryptString: () => {
        throw new Error('must not encrypt')
      },
      decryptString: () => {
        throw new Error('must not decrypt')
      }
    })

    setRequireOsBackedCredentialProtectionResolver(() => true)
    await expect(
      createEncryptedAntigravityAccountStore(path).write({ accounts: [], selectedAccountId: null })
    ).rejects.toThrow('Protected secret storage')
    expect(readFileSync(path).equals(before)).toBe(true)

    // With the requirement off the mock guard no longer refuses; the write now reaches the
    // encrypt call (which this fake makes throw), proving the refusal above was the requirement's.
    setRequireOsBackedCredentialProtectionResolver(() => false)
    await expect(
      createEncryptedAntigravityAccountStore(path).write({ accounts: [], selectedAccountId: null })
    ).rejects.toThrow('could not be saved')
  })

  it('refuses a mock keychain before the macOS async adapter when required', async () => {
    const h = harness()
    await h.service.addCurrentAccount()
    const path = join(dir, 'vault')
    await createEncryptedAntigravityAccountStore(path).write(h.getVault())
    const before = readFileSync(path)
    const sealAsync = vi.fn(async () => {
      throw new Error('must not seal async')
    })
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      describeSealing: () => ({ kind: 'os-keychain' }),
      mockKeychain: () => true,
      encryptString: () => {
        throw new Error('must not encrypt')
      },
      decryptString: () => {
        throw new Error('must not decrypt')
      },
      asyncProtection: {
        isProtectedAsync: async () => true,
        sealAsync,
        unsealAsync: async () => {
          throw new Error('must not unseal async')
        }
      }
    })
    setRequireOsBackedCredentialProtectionResolver(() => true)

    const originalPlatform = process.platform
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    try {
      await expect(
        createEncryptedAntigravityAccountStore(path).write({
          accounts: [],
          selectedAccountId: null
        })
      ).rejects.toThrow('Protected secret storage')
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform })
    }
    expect(sealAsync).not.toHaveBeenCalled()
    expect(readFileSync(path).equals(before)).toBe(true)
  })

  it('keeps a mock-saved vault readable when the requirement is later enabled, while writes refuse', async () => {
    const h = harness()
    await h.service.addCurrentAccount()
    const path = join(dir, 'vault')
    await createEncryptedAntigravityAccountStore(path).write(h.getVault())
    // Same reversible sealing, now reported as a mock keychain: reads must not be policy-gated.
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      describeSealing: () => ({ kind: 'os-keychain' }),
      mockKeychain: () => true,
      encryptString: (value) => Buffer.from(`sealed:${Buffer.from(value).toString('base64')}`),
      decryptString: (value) => {
        if (!value.toString().startsWith('sealed:')) {
          throw new Error('synthetic decrypt failure')
        }
        return Buffer.from(value.toString().slice(7), 'base64').toString()
      }
    })
    setRequireOsBackedCredentialProtectionResolver(() => true)

    const read = await createEncryptedAntigravityAccountStore(path).read()
    expect(read.accounts).toHaveLength(h.getVault().accounts.length)
    await expect(
      createEncryptedAntigravityAccountStore(path).write({ accounts: [], selectedAccountId: null })
    ).rejects.toThrow('Protected secret storage')
  })

  it('refuses host-key sealing in the sync branch only when OS-backed protection is required', async () => {
    const h = harness()
    await h.service.addCurrentAccount()
    const path = join(dir, 'vault')
    await createEncryptedAntigravityAccountStore(path).write(h.getVault())
    const before = readFileSync(path)
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => 'sealed with a host-held key',
      describeSealing: () => ({ kind: 'host-key', warning: 'host-held key' }),
      encryptString: (value) => Buffer.from(`sealed:${Buffer.from(value).toString('base64')}`),
      decryptString: (value) => {
        if (!value.toString().startsWith('sealed:')) {
          throw new Error('synthetic decrypt failure')
        }
        return Buffer.from(value.toString().slice(7), 'base64').toString()
      }
    })

    setRequireOsBackedCredentialProtectionResolver(() => true)
    await expect(
      createEncryptedAntigravityAccountStore(path).write({ accounts: [], selectedAccountId: null })
    ).rejects.toThrow('Protected secret storage')
    expect(readFileSync(path).equals(before)).toBe(true)

    setRequireOsBackedCredentialProtectionResolver(() => false)
    await createEncryptedAntigravityAccountStore(path).write({
      accounts: [],
      selectedAccountId: null
    })
    expect(readFileSync(path).equals(before)).toBe(false)
  })
})
