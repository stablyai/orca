import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import { savedCredentialUnreadable } from './saved-credential-readability'

const PREFIX = 'orca-test-key:v1:'

function envelope(kind: string, payload: string): string {
  return `${PREFIX}${kind}:${Buffer.from(payload, 'utf8').toString('base64')}`
}

describe('savedCredentialUnreadable envelope kinds', () => {
  let dir: string
  let path: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-readability-'))
    path = join(dir, 'key.enc')
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (plaintext) => Buffer.from(`sealed:${plaintext}`, 'utf8'),
      decryptString: (cipher) => {
        const text = cipher.toString('utf8')
        if (!text.startsWith('sealed:')) {
          throw new Error('foreign ciphertext')
        }
        return text.slice('sealed:'.length)
      },
      describeProtectionGap: () => null,
      describeSealing: () => ({ kind: 'os-keychain' })
    })
  })

  afterEach(() => {
    _resetSecretStoreForTests()
    rmSync(dir, { recursive: true, force: true })
  })

  it('accepts generic encrypted and os-sealed envelopes this host can decrypt', async () => {
    writeFileSync(path, envelope('encrypted', 'sealed:fixture-key'), 'utf8')
    await expect(
      savedCredentialUnreadable({ path, envelopePrefix: PREFIX })
    ).resolves.toBeUndefined()

    writeFileSync(path, envelope('os-sealed', 'sealed:fixture-key'), 'utf8')
    await expect(
      savedCredentialUnreadable({ path, envelopePrefix: PREFIX })
    ).resolves.toBeUndefined()
  })

  it('still reports foreign os-sealed ciphertext as sealed-elsewhere', async () => {
    writeFileSync(path, envelope('os-sealed', 'other-app-seal'), 'utf8')
    await expect(savedCredentialUnreadable({ path, envelopePrefix: PREFIX })).resolves.toBe(
      'sealed-elsewhere'
    )
  })

  it('keeps plaintext readable and unknown kinds unreadable', async () => {
    writeFileSync(path, envelope('plaintext', 'fixture-key'), 'utf8')
    await expect(
      savedCredentialUnreadable({ path, envelopePrefix: PREFIX })
    ).resolves.toBeUndefined()

    writeFileSync(path, envelope('weird-kind', 'sealed:fixture-key'), 'utf8')
    await expect(savedCredentialUnreadable({ path, envelopePrefix: PREFIX })).resolves.toBe(
      'unreadable'
    )
  })
})
