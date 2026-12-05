import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
import { BotProviderStore } from './bot-provider-store'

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

  it('refuses saving and reports non-secure protection when Linux basic_text reports describeSealing() === none even if isEncryptionAvailable() is true (H8)', async () => {
    const basicTextReason =
      'Secrets are obfuscated with a built-in key, not protected by the OS keyring. Install and unlock gnome-keyring or kwallet, then restart Orca, to seal them properly.'
    const basicTextStore: SecretStore = {
      ...createMockSealedSecretStore(true),
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => basicTextReason,
      describeSealing: () => ({ kind: 'none', reason: basicTextReason })
    }
    setSecretStore(basicTextStore)

    const store = new BotProviderCredentialStore(tempRoot)
    const fakeKey = 'sk-ant-mock-linux-basic-text-rejected'

    let caught: unknown
    try {
      await store.save({
        providerId: 'prov-linux',
        credentialRef: 'cred-linux',
        executionHostId: 'local',
        apiKey: fakeKey
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(BotProviderError)
    if (caught instanceof BotProviderError) {
      expect(caught.code).toBe('credential_storage_unavailable')
      expect(caught.message).toContain('gnome-keyring')
      expect(caught.message).not.toContain(fakeKey)
    }
    expect(existsSync(botProviderCredentialsFilePath(tempRoot))).toBe(false)

    // When a sealed credential already exists from an earlier unlocked keyring, basic_text must report
    // protection as 'none' and hasCredential=false rather than 'os-keychain' / Stored securely.
    setSecretStore(createMockSealedSecretStore(true))
    const providers = new BotProviderStore(tempRoot, store)
    const created = await providers.create({
      displayName: 'Linux Check',
      adapter: 'claude',
      protocol: 'anthropic-messages'
    })
    await store.save({
      providerId: created.id,
      credentialRef: created.credentialRef,
      executionHostId: 'local',
      apiKey: 'sk-ant-mock-earlier-sealed'
    })

    setSecretStore(basicTextStore)
    expect(
      await store.read({
        providerId: created.id,
        credentialRef: created.credentialRef,
        executionHostId: 'local'
      })
    ).toBeNull()
    expect(
      await store.describeProtection({
        providerId: created.id,
        credentialRef: created.credentialRef,
        executionHostId: 'local'
      })
    ).toBe('none')
    const publicView = await providers.toPublicView(created, 'local')
    expect(publicView.credentialProtection).toBe('none')
    expect(publicView.hasCredential).toBe(false)
  })

  it('throws and preserves the original file when the credential file is corrupted instead of treating it as empty and overwriting', async () => {
    const store = new BotProviderCredentialStore(tempRoot)
    const filePath = botProviderCredentialsFilePath(tempRoot)
    const corruptedJson = '{"version":1,"envelopes":{"local::existing":'
    writeFileSync(filePath, corruptedJson, 'utf8')

    await expect(
      store.read({ providerId: 'prov-a', credentialRef: 'existing', executionHostId: 'local' })
    ).rejects.toMatchObject({ code: 'credential_storage_unavailable' })

    await expect(
      store.save({
        providerId: 'prov-b',
        credentialRef: 'cred-b',
        executionHostId: 'local',
        apiKey: 'sk-ant-mock-must-not-overwrite'
      })
    ).rejects.toMatchObject({ code: 'credential_storage_unavailable' })

    await expect(
      store.delete({ credentialRef: 'existing', executionHostId: 'local' })
    ).rejects.toMatchObject({ code: 'credential_storage_unavailable' })

    expect(readFileSync(filePath, 'utf8')).toBe(corruptedJson)

    // Also reject structurally invalid / non-sealed envelope entries without overwriting.
    const invalidEnvelopeJson = JSON.stringify({
      version: 1,
      envelopes: { 'local::tampered': 'plaintext-not-sealed' }
    })
    writeFileSync(filePath, invalidEnvelopeJson, 'utf8')

    await expect(
      store.save({
        providerId: 'prov-c',
        credentialRef: 'cred-c',
        executionHostId: 'local',
        apiKey: 'sk-ant-mock-must-not-overwrite-2'
      })
    ).rejects.toMatchObject({ code: 'credential_storage_unavailable' })
    expect(readFileSync(filePath, 'utf8')).toBe(invalidEnvelopeJson)
  })
})
