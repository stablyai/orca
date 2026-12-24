import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  _resetRequireOsBackedCredentialProtectionForTests,
  CredentialProtectionRefusedError,
  setRequireOsBackedCredentialProtectionResolver
} from '../../shared/secure-storage/credential-protection-requirement'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretStore
} from '../../shared/secure-storage/secret-store'
import { DesktopBackendSecretStore } from '../backend/desktop-backend-secret-store'
import {
  DESKTOP_SECRETS_SEAL_METHOD,
  DESKTOP_SECRETS_UNSEAL_METHOD,
  DesktopSecretsSealParamsSchema,
  DesktopSecretsUnsealParamsSchema
} from '../../shared/backend/desktop-secrets-contract'
import { createOrcadSecretStore } from '../orcad/credentials/orcad-secret-store'
import {
  CredentialDecryptionError,
  readStoredCredentialToken,
  writeEncryptedCredential
} from './integration-credential-file'
import { TelegramCredentialStore } from '../telegram/telegram-credential-store'
import { createIntegrationTokenFileCache } from './integration-token-file-cache'

describe('integration-credential-file async secret sealing', () => {
  let dir: string
  let syncStore: SecretStore

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-integration-cred-'))
    const orcadStore = createOrcadSecretStore()
    await orcadStore.prepare({
      keyDir: dir,
      platform: 'linux',
      env: {},
      legacyKeyring: null,
      machineIdentity: () => '0123456789abcdef0123456789abcdef'
    })
    syncStore = orcadStore
  })

  afterEach(() => {
    _resetRequireOsBackedCredentialProtectionForTests()
    _resetSecretStoreForTests()
    rmSync(dir, { recursive: true, force: true })
  })

  it('rethrows secrets-unavailable, disconnect, and abort errors without reporting an unreadable credential', async () => {
    const sealed = syncStore.encryptString('jira_secret_token')
    const tokenPath = join(dir, 'jira-token.enc')

    let mode: 'unavailable' | 'disconnected' | 'abort' | 'overload' | 'corrupt' | 'ok' =
      'unavailable'
    const backendStore = new DesktopBackendSecretStore(
      async (method, params) => {
        if (method === DESKTOP_SECRETS_SEAL_METHOD) {
          const { plaintext } = DesktopSecretsSealParamsSchema.parse(params)
          return { ciphertext: syncStore.encryptString(plaintext).toString('base64') }
        }
        if (method === DESKTOP_SECRETS_UNSEAL_METHOD) {
          if (mode === 'unavailable') {
            throw new Error('secrets_unavailable: encryption is unavailable')
          }
          if (mode === 'disconnected') {
            throw new Error('Orca disconnected. Try again after it reconnects.')
          }
          if (mode === 'abort') {
            const abortError = new Error('Operation cancelled')
            abortError.name = 'AbortError'
            throw abortError
          }
          if (mode === 'overload') {
            throw new Error(
              'Too many secrets requests. Try again when the current requests finish.'
            )
          }
          if (mode === 'corrupt') {
            throw new Error('secrets_unseal_failed')
          }
          const { ciphertext } = DesktopSecretsUnsealParamsSchema.parse(params)
          return {
            plaintext: syncStore.decryptString(Buffer.from(ciphertext, 'base64')),
            shouldReEncrypt: false
          }
        }
        throw new Error(`unexpected method: ${method}`)
      },
      {
        encryptionAvailable: true,
        electronSyncAvailable: true,
        protectionGap: null,
        sealing: { kind: 'os-keychain' },
        mockKeychain: false
      }
    )
    setSecretStore(backendStore)
    await writeEncryptedCredential('Jira', tokenPath, 'jira_secret_token')

    for (const nextMode of ['unavailable', 'disconnected', 'abort', 'overload'] as const) {
      mode = nextMode
      const err = await readStoredCredentialToken('Jira', sealed).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(Error)
      expect(err).not.toBeInstanceOf(CredentialDecryptionError)
    }

    // Concurrent reads stay bounded below the backend secrets RPC limit and all succeed.
    let inFlight = 0
    let maxInFlight = 0
    const boundedStore = new DesktopBackendSecretStore(
      async (method, params) => {
        if (method === DESKTOP_SECRETS_UNSEAL_METHOD) {
          inFlight += 1
          maxInFlight = Math.max(maxInFlight, inFlight)
          await Promise.resolve()
          inFlight -= 1
          const { ciphertext } = DesktopSecretsUnsealParamsSchema.parse(params)
          return {
            plaintext: syncStore.decryptString(Buffer.from(ciphertext, 'base64')),
            shouldReEncrypt: false
          }
        }
        throw new Error(`unexpected method: ${method}`)
      },
      {
        encryptionAvailable: true,
        electronSyncAvailable: true,
        protectionGap: null,
        sealing: { kind: 'os-keychain' },
        mockKeychain: false
      }
    )
    setSecretStore(boundedStore)
    const results = await Promise.all(
      Array.from({ length: 65 }, () => readStoredCredentialToken('Jira', sealed))
    )
    expect(results.every((r) => r === 'jira_secret_token')).toBe(true)
    expect(maxInFlight).toBeLessThanOrEqual(8)
    setSecretStore(backendStore)

    // Token file cache must not poison its error state on transient disconnects and must recover on retry.
    const cache = createIntegrationTokenFileCache({
      service: 'Jira',
      filePath: () => tokenPath
    })
    mode = 'disconnected'
    expect(await cache.read('site-1')).toBeNull()
    expect(await cache.error('site-1')).toBeUndefined()

    mode = 'ok'
    expect(await cache.read('site-1')).toBe('jira_secret_token')

    mode = 'corrupt'
    await expect(readStoredCredentialToken('Jira', sealed)).rejects.toBeInstanceOf(
      CredentialDecryptionError
    )
  })

  it('refuses integration saves when required OS-backed protection is unavailable, leaving the file intact; plaintext fallback stays when not required', async () => {
    const tokenPath = join(dir, 'jira-token.enc')
    await writeEncryptedCredential('Jira', tokenPath, 'jira_existing_token')
    const before = readFileSync(tokenPath)

    setSecretStore({
      isEncryptionAvailable: () => false,
      encryptString: () => {
        throw new Error('unavailable')
      },
      decryptString: () => {
        throw new Error('unavailable')
      },
      describeProtectionGap: () => 'no OS keyring',
      describeSealing: () => ({ kind: 'none', reason: 'no OS keyring' })
    })
    setRequireOsBackedCredentialProtectionResolver(() => true)
    await expect(writeEncryptedCredential('Jira', tokenPath, 'jira_new_token')).rejects.toThrow(
      'OS-backed protection is required'
    )
    await expect(
      writeEncryptedCredential('Jira', tokenPath, 'jira_new_token')
    ).rejects.toBeInstanceOf(CredentialProtectionRefusedError)
    const afterRefusal = readFileSync(tokenPath)
    expect(afterRefusal.length).toBe(before.length)
    expect(afterRefusal.equals(before)).toBe(true)

    setRequireOsBackedCredentialProtectionResolver(() => false)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await writeEncryptedCredential('Jira', tokenPath, 'jira_new_token')
    expect(readFileSync(tokenPath, 'utf8')).toBe('jira_new_token')
    warnSpy.mockRestore()
  })

  it('makes one sealing decision at write time: a backend flipping unavailable after the decision never falls back to plaintext', async () => {
    const tokenPath = join(dir, 'jira-token.enc')
    await writeEncryptedCredential('Jira', tokenPath, 'jira_existing_token')
    const before = readFileSync(tokenPath)

    let probes = 0
    setSecretStore({
      isEncryptionAvailable: () => {
        probes += 1
        return probes === 1
      },
      encryptString: () => {
        throw new Error('secrets_unavailable: keyring went away mid-save')
      },
      decryptString: () => {
        throw new Error('unavailable')
      },
      describeProtectionGap: () => null,
      describeSealing: () => ({ kind: 'os-keychain' })
    })
    setRequireOsBackedCredentialProtectionResolver(() => true)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await expect(writeEncryptedCredential('Jira', tokenPath, 'jira_new_token')).rejects.toThrow(
      'keyring went away'
    )
    expect(probes).toBe(1)
    const afterFailure = readFileSync(tokenPath)
    expect(afterFailure.length).toBe(before.length)
    expect(afterFailure.equals(before)).toBe(true)
    expect(warnSpy).not.toHaveBeenCalled()
    warnSpy.mockRestore()
  })

  it('never re-seals the other bots weakly when a removal is refused', async () => {
    const store = new TelegramCredentialStore(join(dir, 'bots.enc'))
    let trusted = true
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeSealing: () =>
        trusted ? { kind: 'os-keychain' } : { kind: 'none', reason: 'basic_text' },
      describeProtectionGap: () => null,
      encryptString: (text) => Buffer.from(`${trusted ? 'keyring' : 'weak'}(${text})`),
      decryptString: (cipher) => cipher.toString().replace(/^\w+\((.*)\)$/s, '$1')
    })
    for (const id of ['100001001', '100002002']) {
      await store.saveBot({
        telegramBotId: id,
        botToken: `${id}:${'a'.repeat(35)}`,
        botUsername: `bot_${id}`,
        botId: id
      })
    }
    const saved = readFileSync(join(dir, 'bots.enc'))
    trusted = false
    setRequireOsBackedCredentialProtectionResolver(() => true)
    await expect(store.deleteBot('100001001')).rejects.toThrow(CredentialProtectionRefusedError)
    expect(readFileSync(join(dir, 'bots.enc')).equals(saved)).toBe(true)
  })
})
