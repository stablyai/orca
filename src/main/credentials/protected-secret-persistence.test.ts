import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import {
  _resetRequireOsBackedCredentialProtectionForTests,
  setRequireOsBackedCredentialProtectionResolver
} from '../../shared/secure-storage/credential-protection-requirement'
import { PROTECTED_SECRET_SLOT } from './protected-secret-persistence'

const cipherState: { available: boolean; sealing: string; encryptCalls: number } = {
  available: true,
  sealing: 'os-keychain',
  encryptCalls: 0
}

describe('ProtectedSecretPersistence', () => {
  beforeEach(() => {
    cipherState.available = true
    cipherState.sealing = 'os-keychain'
    cipherState.encryptCalls = 0
    setSecretStore({
      isEncryptionAvailable: () => cipherState.available,
      encryptString: (plaintext) => {
        cipherState.encryptCalls += 1
        return Buffer.from(`encrypted:${plaintext}`)
      },
      decryptString: (ciphertext) => ciphertext.toString().slice('encrypted:'.length),
      describeProtectionGap: () => null,
      describeSealing: () =>
        cipherState.sealing === 'os-keychain'
          ? ({ kind: 'os-keychain' } as const)
          : ({ kind: 'host-key', warning: 'host-held key' } as const)
    })
  })

  afterEach(() => {
    _resetRequireOsBackedCredentialProtectionForTests()
  })

  it('keeps unavailable ciphertext sealed across recovery until replacement or clear', async () => {
    const { ProtectedSecretPersistence } = await import('./protected-secret-persistence')
    const secrets = new ProtectedSecretPersistence()
    const slot = 'protected-slot'
    const ciphertext = Buffer.from('encrypted:original').toString('base64')

    cipherState.available = false
    expect(secrets.decryptWithStatus(slot, ciphertext)).toEqual({
      plaintext: '',
      status: 'unavailable'
    })
    expect(secrets.isSealed(slot, ciphertext)).toBe(true)
    expect(secrets.encrypt(slot, '')).toEqual({
      blob: ciphertext,
      degraded: true,
      hashValue: ciphertext
    })
    expect(secrets.hasPendingEncryption()).toBe(false)

    cipherState.available = true
    expect(secrets.encrypt(slot, '')).toEqual({
      blob: ciphertext,
      degraded: false,
      hashValue: ciphertext
    })
    expect(secrets.encrypt(slot, 'replacement').blob).not.toBe(ciphertext)

    secrets.removeRetainedBlob(slot)
    expect(secrets.encrypt(slot, '')).toEqual({ blob: '', degraded: false })
  })

  it('preserves the existing cookie ciphertext without weak re-sealing under the requirement', async () => {
    const { ProtectedSecretPersistence } = await import('./protected-secret-persistence')
    const secrets = new ProtectedSecretPersistence()
    const slot = PROTECTED_SECRET_SLOT.opencodeSessionCookie
    const ciphertext = Buffer.from('encrypted:original-cookie').toString('base64')

    // Loaded under trusted sealing, so the plaintext/ciphertext pairing is known.
    expect(secrets.decryptWithStatus(slot, ciphertext)).toEqual({
      plaintext: 'original-cookie',
      status: 'decrypted'
    })
    expect(cipherState.encryptCalls).toBe(0)

    // The backend drops to host-key sealing while the requirement is on: an unrelated
    // save of the unchanged cookie keeps the existing ciphertext, sealing nothing.
    cipherState.sealing = 'host-key'
    setRequireOsBackedCredentialProtectionResolver(() => true)
    expect(secrets.encrypt(slot, 'original-cookie')).toEqual({
      blob: ciphertext,
      degraded: true,
      hashValue: ciphertext
    })
    expect(cipherState.encryptCalls).toBe(0)
    expect(secrets.hasPendingEncryptionFor(slot)).toBe(false)

    // A replacement is not weakly sealed either; it stays pending, surfacing non-durability.
    expect(secrets.encrypt(slot, 'replacement-cookie')).toEqual({
      blob: ciphertext,
      degraded: true
    })
    expect(cipherState.encryptCalls).toBe(0)
    expect(secrets.hasPendingEncryptionFor(slot)).toBe(true)

    // Once trusted sealing returns, the replacement seals and commits; only then does
    // its pairing make later weak-backend saves preserve its ciphertext.
    cipherState.sealing = 'os-keychain'
    const sealed = secrets.encrypt(slot, 'replacement-cookie')
    expect(sealed.blob).not.toBe(ciphertext)
    if (!sealed.retentionUpdate) {
      throw new Error('expected a retention update for the sealed replacement')
    }
    secrets.commitRetentionUpdates([sealed.retentionUpdate])
    cipherState.sealing = 'host-key'
    const callsBefore = cipherState.encryptCalls
    expect(secrets.encrypt(slot, 'replacement-cookie')).toEqual({
      blob: sealed.blob,
      degraded: true,
      hashValue: sealed.blob
    })
    expect(cipherState.encryptCalls).toBe(callsBefore)
  })
})
