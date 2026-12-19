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
import { refuseUnsealedSecrets } from './bot-tool-credential-envelope'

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
})
