import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import {
  cliVaultFile,
  EMPTY_CLI_VAULT,
  isSafeVaultRelativePath,
  sealCliVaultFileBytes,
  unsealCliVaultFileBytes
} from './cli-vault-file'

describe('cli-vault sealed file boundary', () => {
  beforeEach(() => {
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (plain) => Buffer.from(`sealed:${plain}`, 'utf8'),
      decryptString: (cipher) => {
        const text = cipher.toString('utf8')
        if (!text.startsWith('sealed:')) {
          throw new Error('bad ciphertext')
        }
        return text.slice('sealed:'.length)
      },
      describeProtectionGap: () => null
    })
  })

  afterEach(() => {
    _resetSecretStoreForTests()
  })

  it('rejects path traversal, absolute paths, backslashes, and null bytes', () => {
    expect(isSafeVaultRelativePath('sso/cache/token.json')).toBe(true)
    expect(isSafeVaultRelativePath('../.bashrc')).toBe(false)
    expect(isSafeVaultRelativePath('a/../../escape')).toBe(false)
    expect(isSafeVaultRelativePath('/etc/passwd')).toBe(false)
    expect(isSafeVaultRelativePath('a\\b')).toBe(false)
    expect(isSafeVaultRelativePath('a\0b')).toBe(false)
  })

  it('binds sealed ciphertext to both entryId and relativePath so cross-entry replay fails', () => {
    const raw = Buffer.from('{"accessToken":"secret-token-value-12345"}')
    const sealed = sealCliVaultFileBytes('entry-a', 'config.json', raw)
    expect(sealed.ok).toBe(true)
    if (!sealed.ok) {
      return
    }

    const valid = unsealCliVaultFileBytes('entry-a', 'config.json', sealed.value)
    expect(valid.ok).toBe(true)
    if (valid.ok) {
      expect(valid.value.equals(raw)).toBe(true)
    }

    // Replaying ciphertext under another entry or path must fail closed.
    expect(unsealCliVaultFileBytes('entry-b', 'config.json', sealed.value).ok).toBe(false)
    expect(unsealCliVaultFileBytes('entry-a', 'other.json', sealed.value).ok).toBe(false)
  })

  it('rejects both reads and writes when OS storage protection has a gap', async () => {
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (plain) => Buffer.from(`sealed:${plain}`, 'utf8'),
      decryptString: (cipher) => cipher.toString('utf8').slice('sealed:'.length),
      describeProtectionGap: () => 'basic_text backend is unprotected'
    })
    const handle = cliVaultFile('/tmp/nonexistent-cli-vault-test.json')
    const readRes = await handle.read()
    const writeRes = await handle.write(EMPTY_CLI_VAULT)
    expect(readRes.ok).toBe(false)
    expect(writeRes.ok).toBe(false)
  })
})
