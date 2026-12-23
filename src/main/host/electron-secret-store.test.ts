import {
  _resetRequireOsBackedCredentialProtectionForTests,
  setRequireOsBackedCredentialProtectionResolver
} from '../../shared/secure-storage/credential-protection-requirement'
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

import { ElectronSecretStore, assessSecretProtection } from './electron-secret-store'

const originalPlatform = process.platform

describe('assessSecretProtection Linux backend determination', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'linux' })
    backendState.available = true
    backendState.backend = null
    backendState.throwOnProbe = false
  })

  afterEach(() => {
    _resetRequireOsBackedCredentialProtectionForTests()
    Object.defineProperty(process, 'platform', { value: originalPlatform })
  })

  it('treats an unnamed backend as before while protection is optional', () => {
    backendState.backend = 'unknown'
    expect(new ElectronSecretStore().describeProtectionGap()).toBeNull()
    expect(new ElectronSecretStore().describeSealing()).toEqual({ kind: 'os-keychain' })
  })

  it('never labels an unknown Linux backend as OS protected', () => {
    setRequireOsBackedCredentialProtectionResolver(() => true)
    const assessment = assessSecretProtection()
    expect(assessment.level).toBe('unavailable')
    expect(assessment.gap).toContain('could not determine')
    expect(new ElectronSecretStore().describeSealing().kind).toBe('none')
  })

  it('never labels a failing Linux backend probe as OS protected', () => {
    setRequireOsBackedCredentialProtectionResolver(() => true)
    backendState.throwOnProbe = true
    const assessment = assessSecretProtection()
    expect(assessment.level).toBe('unavailable')
    expect(new ElectronSecretStore().describeSealing().kind).toBe('none')
  })

  it('reports OS protection only for a known real keyring backend', () => {
    backendState.backend = 'gnome_libsecret'
    expect(assessSecretProtection()).toEqual({ level: 'os', gap: null })
    expect(new ElectronSecretStore().describeSealing()).toEqual({ kind: 'os-keychain' })
  })

  it('never labels the literal unknown Linux backend as OS protected', () => {
    setRequireOsBackedCredentialProtectionResolver(() => true)
    backendState.backend = 'unknown'
    expect(assessSecretProtection().level).toBe('unavailable')
    expect(new ElectronSecretStore().describeSealing().kind).toBe('none')
  })

  it('keeps basic_text obfuscated, not OS protected', () => {
    backendState.backend = 'basic_text'
    expect(assessSecretProtection().level).toBe('obfuscated')
    expect(new ElectronSecretStore().describeSealing().kind).toBe('none')
  })
})
