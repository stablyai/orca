import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretStore
} from '../../shared/secure-storage/secret-store'
import {
  isIntegrationCredentialDecryptionError,
  linearCredentialErrorMessage
} from '../../shared/secure-storage/integration-credential-errors'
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

  it('qualifies the message only for the other copy’s file format', async () => {
    const desktopStore: SecretStore = {
      ...syncStore,
      isHeadlessServer: undefined,
      decryptString: () => {
        throw new Error('decrypt failed')
      }
    }
    const plaintextStore = createOrcadSecretStore(() => {})
    await plaintextStore.prepare({
      keyDir: dir,
      env: { ORCA_HEADLESS_SECRET_STORE: 'plaintext' },
      machineIdentity: () => null
    })
    const headlessFile = syncStore.encryptString('lin_api_secret')
    const desktopFile = Buffer.from('v11\0sealed')
    // Released clients match this sentence, so it must never change.
    const legacy =
      'Could not decrypt saved Linear credential. Approve Keychain access or reconnect Linear.'
    const qualified = `${legacy} If another copy of Orca saved it, Keychain approval will not help. Reconnecting may cause that copy to lose access.`
    for (const [store, raw, text] of [
      [desktopStore, headlessFile, qualified],
      [syncStore, desktopFile, qualified],
      [desktopStore, desktopFile, legacy],
      [syncStore, headlessFile.subarray(0, -1), legacy],
      [plaintextStore, headlessFile, legacy]
    ] as const) {
      setSecretStore(store)
      await expect(readStoredCredentialToken('Linear', raw)).rejects.toHaveProperty('message', text)
    }
    setSecretStore(syncStore)
    expect(await readStoredCredentialToken('Linear', Buffer.from('v10-token'))).toBe('v10-token')

    const display =
      'Unable to read saved Linear login. Another copy of Orca may have saved it. Reconnect Linear; that copy may lose access.'
    expect(linearCredentialErrorMessage(`Error: ${qualified} at /private/path`)).toBe(display)
    expect(linearCredentialErrorMessage(display)).toBe(display)
    expect(isIntegrationCredentialDecryptionError(display)).toBe(true)
  })
})
