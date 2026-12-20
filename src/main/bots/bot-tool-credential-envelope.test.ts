import { afterEach, describe, expect, it } from 'vitest'
import {
  _resetRequireOsBackedCredentialProtectionForTests,
  setRequireOsBackedCredentialProtectionResolver
} from '../../shared/secure-storage/credential-protection-requirement'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretSealing
} from '../../shared/secure-storage/secret-store'
import { refuseUnsealedSecrets, sealEntry } from './bot-tool-credential-envelope'

function installStore(available: boolean, sealing: SecretSealing): void {
  setSecretStore({
    isEncryptionAvailable: () => available,
    encryptString: (plaintext) => Buffer.from(plaintext, 'utf8'),
    decryptString: (ciphertext) => ciphertext.toString('utf8'),
    describeProtectionGap: () => (available ? null : 'no OS keyring'),
    describeSealing: () => sealing
  })
}

describe('refuseUnsealedSecrets OS-backed requirement', () => {
  afterEach(() => {
    _resetRequireOsBackedCredentialProtectionForTests()
    _resetSecretStoreForTests()
  })

  it('refuses secret saves under host-key sealing when OS-backed protection is required', () => {
    installStore(true, { kind: 'host-key', warning: 'host-held key' })
    setRequireOsBackedCredentialProtectionResolver(() => true)
    expect(() => refuseUnsealedSecrets(true)).toThrow('OS-backed protection is required')
    expect(() => refuseUnsealedSecrets(true)).toThrow('host-key')
  })

  it('allows secret saves under OS-keychain sealing when required', () => {
    installStore(true, { kind: 'os-keychain' })
    setRequireOsBackedCredentialProtectionResolver(() => true)
    expect(() => refuseUnsealedSecrets(true)).not.toThrow()
  })

  it('keeps the existing unavailable refusal when the requirement is off', () => {
    installStore(false, { kind: 'none', reason: 'no OS keyring' })
    expect(() => refuseUnsealedSecrets(true)).toThrow('system keyring')
    expect(() => refuseUnsealedSecrets(false)).not.toThrow()
  })

  it('passes secretless metadata under the requirement without sealing it as plaintext on a sealing host', () => {
    installStore(true, { kind: 'host-key', warning: 'host-held key' })
    setRequireOsBackedCredentialProtectionResolver(() => true)
    const decision = refuseUnsealedSecrets(false)
    expect(decision?.refusal).toBeNull()
    const sealed = sealEntry(
      'folder',
      'entry-1',
      {
        kind: 'oauth',
        url: 'https://example.test',
        grant: 1,
        revision: 1,
        record: { resource: 'x' }
      },
      decision
    )
    expect(sealed.envelope.startsWith('sealed:')).toBe(true)
  })

  it('passes secretless metadata as plaintext only where nothing can seal', () => {
    installStore(false, { kind: 'none', reason: 'no OS keyring' })
    setRequireOsBackedCredentialProtectionResolver(() => true)
    const decision = refuseUnsealedSecrets(false)
    const sealed = sealEntry(
      'folder',
      'entry-1',
      { kind: 'headers', url: 'https://example.test', headers: {} },
      decision
    )
    expect(sealed.envelope.startsWith('plain:')).toBe(true)
  })

  it('never seals plaintext when the probe flips available-then-unavailable after approval', () => {
    let probes = 0
    setSecretStore({
      isEncryptionAvailable: () => {
        probes += 1
        return probes === 1
      },
      encryptString: (plaintext) => Buffer.from(plaintext, 'utf8'),
      decryptString: (ciphertext) => ciphertext.toString('utf8'),
      describeProtectionGap: () => null,
      describeSealing: () => ({ kind: 'os-keychain' })
    })
    setRequireOsBackedCredentialProtectionResolver(() => true)

    // Approval sees the trusted backend; the seal-time decision must not downgrade to plaintext.
    expect(() => refuseUnsealedSecrets(true)).not.toThrow()
    expect(() =>
      sealEntry('folder', 'entry-1', { kind: 'headers', url: 'https://example.test', headers: {} })
    ).toThrow('OS-backed protection is required')
  })

  it('threads the approval decision into sealEntry so a later flip cannot change the outcome', () => {
    let probes = 0
    setSecretStore({
      isEncryptionAvailable: () => {
        probes += 1
        return probes === 1
      },
      encryptString: (plaintext) => Buffer.from(`sealed:${plaintext}`, 'utf8'),
      decryptString: (ciphertext) => ciphertext.toString('utf8'),
      describeProtectionGap: () => null,
      describeSealing: () => ({ kind: 'os-keychain' })
    })
    setRequireOsBackedCredentialProtectionResolver(() => true)

    const decision = refuseUnsealedSecrets(true)
    const sealed = sealEntry(
      'folder',
      'entry-1',
      {
        kind: 'headers',
        url: 'https://example.test',
        headers: { Authorization: 'Bearer fixture' }
      },
      decision
    )
    expect(sealed.envelope.startsWith('sealed:')).toBe(true)
    expect(probes).toBe(1)
  })

  it('never seals plaintext when the probe flips unavailable-then-available', () => {
    let available = false
    setSecretStore({
      isEncryptionAvailable: () => available,
      encryptString: (plaintext) => Buffer.from(`sealed:${plaintext}`, 'utf8'),
      decryptString: (ciphertext) => ciphertext.toString('utf8'),
      describeProtectionGap: () => (available ? null : 'no OS keyring'),
      describeSealing: () =>
        available ? { kind: 'os-keychain' } : { kind: 'none', reason: 'no OS keyring' }
    })
    setRequireOsBackedCredentialProtectionResolver(() => true)
    const entry = { kind: 'headers', url: 'https://example.test', headers: {} } as const

    expect(() => refuseUnsealedSecrets(true)).toThrow('OS-backed protection is required')
    expect(() => sealEntry('folder', 'entry-1', entry)).toThrow('OS-backed protection is required')

    available = true
    const sealed = sealEntry('folder', 'entry-1', entry)
    expect(sealed.envelope.startsWith('sealed:')).toBe(true)
  })
})
