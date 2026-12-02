import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretStore
} from '../../shared/secure-storage/secret-store'
import { BotProviderError } from '../../shared/bots/bot-provider-errors'
import {
  BotProviderCredentialStore,
  botProviderCredentialsFilePath
} from './bot-provider-credentials'

function createMockSealedSecretStore(available = true): SecretStore {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plainText: string) =>
      Buffer.from(`ENC_MOCK_V1:${Buffer.from(plainText, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (cipher: Buffer) => {
      const text = cipher.toString('utf8')
      if (!text.startsWith('ENC_MOCK_V1:')) {
        throw new Error('decryption failed')
      }
      return Buffer.from(text.slice('ENC_MOCK_V1:'.length), 'base64').toString('utf8')
    },
    describeProtectionGap: () => (available ? null : 'No OS keychain'),
    describeSealing: () =>
      available ? { kind: 'os-keychain' } : { kind: 'none', reason: 'No OS keychain' }
  }
}

describe('BotProviderCredentialStore (A09)', () => {
  let tempRoot: string

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'orca-bot-provider-creds-'))
    setSecretStore(createMockSealedSecretStore(true))
  })

  afterEach(() => {
    _resetSecretStoreForTests()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('seals credentials via SecretStore, never writes plaintext to disk, and supports add/replace/delete (A09)', async () => {
    const store = new BotProviderCredentialStore(tempRoot)
    const fakeKey1 = 'sk-ant-mock-0001-first-secret-value'
    const fakeKey2 = 'sk-ant-mock-0002-replaced-secret-value'

    await store.save({
      providerId: 'prov-a',
      credentialRef: 'cred-ref-a',
      executionHostId: 'local',
      apiKey: fakeKey1
    })

    expect(
      await store.has({
        providerId: 'prov-a',
        credentialRef: 'cred-ref-a',
        executionHostId: 'local'
      })
    ).toBe(true)
    expect(
      await store.read({
        providerId: 'prov-a',
        credentialRef: 'cred-ref-a',
        executionHostId: 'local'
      })
    ).toBe(fakeKey1)

    const diskContent = readFileSync(botProviderCredentialsFilePath(tempRoot), 'utf8')
    expect(diskContent).not.toContain(fakeKey1)
    expect(diskContent).toContain('sealed:')

    // Replace credential
    await store.save({
      providerId: 'prov-a',
      credentialRef: 'cred-ref-a',
      executionHostId: 'local',
      apiKey: fakeKey2
    })
    expect(
      await store.read({
        providerId: 'prov-a',
        credentialRef: 'cred-ref-a',
        executionHostId: 'local'
      })
    ).toBe(fakeKey2)
    expect(readFileSync(botProviderCredentialsFilePath(tempRoot), 'utf8')).not.toContain(fakeKey2)

    // Delete credential
    await store.delete({ credentialRef: 'cred-ref-a', executionHostId: 'local' })
    expect(
      await store.has({
        providerId: 'prov-a',
        credentialRef: 'cred-ref-a',
        executionHostId: 'local'
      })
    ).toBe(false)
    expect(
      await store.read({
        providerId: 'prov-a',
        credentialRef: 'cred-ref-a',
        executionHostId: 'local'
      })
    ).toBeNull()
  })

  it('refuses saving credentials when OS keychain encryption is unavailable (no plaintext fallback) (A09)', async () => {
    setSecretStore(createMockSealedSecretStore(false))
    const store = new BotProviderCredentialStore(tempRoot)

    await expect(
      store.save({
        providerId: 'prov-a',
        credentialRef: 'cred-ref-a',
        executionHostId: 'local',
        apiKey: 'sk-ant-mock-refuse-plaintext'
      })
    ).rejects.toThrowError(BotProviderError)

    try {
      await store.save({
        providerId: 'prov-a',
        credentialRef: 'cred-ref-a',
        executionHostId: 'local',
        apiKey: 'sk-ant-mock-refuse-plaintext'
      })
    } catch (error) {
      expect(error).toBeInstanceOf(BotProviderError)
      if (error instanceof BotProviderError) {
        expect(error.code).toBe('credential_storage_unavailable')
      }
    }
  })

  it('rejects reading an envelope bound to a different providerId or executionHostId (A08, A09)', async () => {
    const store = new BotProviderCredentialStore(tempRoot)
    await store.save({
      providerId: 'prov-a',
      credentialRef: 'cred-ref-a',
      executionHostId: 'local',
      apiKey: 'sk-ant-mock-bound-key'
    })

    // Wrong providerId fails closed
    expect(
      await store.read({
        providerId: 'prov-b',
        credentialRef: 'cred-ref-a',
        executionHostId: 'local'
      })
    ).toBeNull()

    // Different executionHostId (remote host) does not see local credential
    expect(
      await store.read({
        providerId: 'prov-a',
        credentialRef: 'cred-ref-a',
        executionHostId: 'ssh:remote-box-1'
      })
    ).toBeNull()
  })
})
