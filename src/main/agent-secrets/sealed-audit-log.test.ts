import { afterEach, describe, expect, it } from 'vitest'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretStore
} from '../../shared/secure-storage/secret-store'
import { secretStoreAuditSeal } from './sealed-audit-log'

// Reversible but not plain text, so a test can tell a sealed line from a raw one.
function store(overrides: Partial<SecretStore> = {}): SecretStore {
  return {
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    encryptString: (plain) => Buffer.from(`sealed:${plain}`),
    decryptString: (cipher) => cipher.toString().replace(/^sealed:/, ''),
    ...overrides
  }
}

describe('secretStoreAuditSeal', () => {
  afterEach(() => _resetSecretStoreForTests())

  it('seals a line through the secret store when the store protects it', () => {
    setSecretStore(store())
    const sealed = secretStoreAuditSeal.seal('a line')
    expect(sealed).toBe(Buffer.from('sealed:a line').toString('base64'))
    expect(secretStoreAuditSeal.unseal(sealed ?? '')).toBe('a line')
  })

  it.each([
    ['no secret store is set up', null],
    ['the store cannot encrypt', store({ isEncryptionAvailable: () => false })],
    [
      'the store names a protection gap',
      store({ describeProtectionGap: () => 'Sealed with a key anyone on this Mac can read.' })
    ]
  ])('writes nothing when %s', (_case, current) => {
    if (current) {
      setSecretStore(current)
    } else {
      _resetSecretStoreForTests()
    }
    expect(secretStoreAuditSeal.seal('a line')).toBeNull()
  })
})
