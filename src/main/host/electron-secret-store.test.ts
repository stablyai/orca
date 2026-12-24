import {
  _resetRequireOsBackedCredentialProtectionForTests,
  resolveCredentialSaveSealing,
  setRequireOsBackedCredentialProtectionResolver
} from '../../shared/secure-storage/credential-protection-requirement'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const backendState = vi.hoisted(
  (): { available: boolean; backend: string | null; throwOnProbe: boolean } => ({
    available: true,
    backend: null,
    throwOnProbe: false
  })
)

vi.mock('electron', () => ({
  app: { commandLine: { hasSwitch: () => false } },
  safeStorage: {
    isEncryptionAvailable: () => backendState.available,
    encryptString: (value: string) => Buffer.from(value, 'utf8'),
    decryptString: (cipher: Buffer) => cipher.toString('utf8'),
    getSelectedStorageBackend: () => {
      if (backendState.throwOnProbe) {
        throw new Error('backend probe failed')
      }
      return backendState.backend
    }
  }
}))

import { ElectronSecretStore } from './electron-secret-store'

const originalPlatform = process.platform

describe('ElectronSecretStore Linux backend determination', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'linux' })
    backendState.available = true
    backendState.backend = null
    backendState.throwOnProbe = false
  })

  afterEach(() => {
    _resetRequireOsBackedCredentialProtectionForTests()
    _resetSecretStoreForTests()
    Object.defineProperty(process, 'platform', { value: originalPlatform })
  })

  it.each(['unknown', null])(
    'reads as before but never counts an unnamed backend (%s) as OS sealed',
    (backend) => {
      backendState.backend = backend
      const store = new ElectronSecretStore()
      setSecretStore(store)
      expect(store.describeSealing()).toEqual({ kind: 'os-keychain' })
      expect(store.decryptString(Buffer.from('saved'))).toBe('saved')
      expect(resolveCredentialSaveSealing()).toMatchObject({ seal: true, osSealed: false })
      setRequireOsBackedCredentialProtectionResolver(() => true)
      expect(resolveCredentialSaveSealing().refusal).toContain('could not determine')
      expect(store.decryptString(Buffer.from('saved'))).toBe('saved')
    }
  )

  it('trusts a named keyring backend', () => {
    backendState.backend = 'gnome_libsecret'
    setSecretStore(new ElectronSecretStore())
    setRequireOsBackedCredentialProtectionResolver(() => true)
    expect(resolveCredentialSaveSealing()).toMatchObject({ refusal: null, osSealed: true })
  })
})
