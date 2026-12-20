import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const storageMocks = vi.hoisted(() => ({
  available: true,
  mockKeychain: false,
  backend: 'gnome_libsecret',
  encryptString: vi.fn((value: string) => Buffer.from(`encrypted:${value}`, 'utf8')),
  decryptString: vi.fn((value: Buffer) => {
    const text = value.toString('utf8')
    if (!text.startsWith('encrypted:')) {
      throw new Error('wrong key or corrupt ciphertext')
    }
    return text.slice('encrypted:'.length)
  })
}))

vi.mock('electron', () => ({
  app: {
    commandLine: {
      hasSwitch: (name: string) => name === 'use-mock-keychain' && storageMocks.mockKeychain
    }
  },
  safeStorage: {
    isEncryptionAvailable: () => storageMocks.available,
    encryptString: storageMocks.encryptString,
    decryptString: storageMocks.decryptString,
    getSelectedStorageBackend: () => storageMocks.backend
  }
}))

import {
  _resetRequireOsBackedCredentialProtectionForTests,
  setRequireOsBackedCredentialProtectionResolver
} from '../../../shared/secure-storage/credential-protection-requirement'
import { PluginSecretsStore } from './plugin-secrets-store'

const roots: string[] = []
const originalPlatform = process.platform

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-plugin-secrets-'))
  roots.push(root)
  return root
}

beforeEach(() => {
  storageMocks.available = true
  storageMocks.mockKeychain = false
  storageMocks.encryptString.mockClear()
  storageMocks.backend = 'gnome_libsecret'
  storageMocks.encryptString.mockImplementation((value) =>
    Buffer.from(`encrypted:${value}`, 'utf8')
  )
  storageMocks.decryptString.mockImplementation((value) => {
    const text = value.toString('utf8')
    if (!text.startsWith('encrypted:')) {
      throw new Error('wrong key or corrupt ciphertext')
    }
    return text.slice('encrypted:'.length)
  })
})

afterEach(async () => {
  _resetRequireOsBackedCredentialProtectionForTests()
  Object.defineProperty(process, 'platform', { value: originalPlatform })
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('PluginSecretsStore', () => {
  it('fails closed without OS encryption and writes no plaintext file', async () => {
    const root = await tempRoot()
    storageMocks.available = false
    const store = new PluginSecretsStore(root, 'acme.demo')

    expect(store.set('token', 'plaintext')).toMatchObject({ ok: false })
    expect(store.get('token')).toMatchObject({ ok: true, value: null })
    await expect(readFile(join(root, 'acme.demo', 'secrets.json.enc'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
  })

  it.skipIf(process.platform !== 'linux')(
    'stores through an unconfirmed backend probe when the policy is off, refuses only when required',
    async () => {
      const root = await tempRoot()
      storageMocks.backend = 'unknown'
      const store = new PluginSecretsStore(root, 'acme.demo')

      // Policy off matches upstream: availability probed true, so the secret stores.
      expect(store.set('token', 'fixture-secret')).toMatchObject({ ok: true })
      expect(store.get('token')).toEqual({ ok: true, value: 'fixture-secret' })

      storageMocks.encryptString.mockClear()
      setRequireOsBackedCredentialProtectionResolver(() => true)
      expect(store.set('token2', 'fixture-secret')).toMatchObject({ ok: false })
      expect(storageMocks.encryptString).not.toHaveBeenCalled()
    }
  )

  it('refuses to store under a mock keychain only when OS-backed protection is required', async () => {
    const root = await tempRoot()
    storageMocks.mockKeychain = true
    const store = new PluginSecretsStore(root, 'acme.demo')

    setRequireOsBackedCredentialProtectionResolver(() => true)
    expect(store.set('token', 'fixture-secret')).toMatchObject({ ok: false })
    expect(storageMocks.encryptString).not.toHaveBeenCalled()
    await expect(readFile(join(root, 'acme.demo', 'secrets.json.enc'))).rejects.toMatchObject({
      code: 'ENOENT'
    })

    setRequireOsBackedCredentialProtectionResolver(() => false)
    expect(store.set('token', 'fixture-secret')).toMatchObject({ ok: true })
  })
})
