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
  credentialDecryptionMessage,
  credentialSealedElsewhereMessage,
  isIntegrationCredentialDecryptionError,
  linearIssueReadFailureMessage
} from '#shared/secure-storage/integration-credential-errors'
import { DesktopBackendSecretStore } from '../backend/desktop-backend-secret-store'
import {
  DESKTOP_SECRETS_SEAL_METHOD,
  DESKTOP_SECRETS_UNSEAL_METHOD,
  DesktopSecretsSealParamsSchema,
  DesktopSecretsUnsealParamsSchema
} from '../../shared/backend/desktop-secrets-contract'
import { isOrcadSealedSecret } from '../orcad/credentials/orcad-secret-sealing'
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

  it('names the other Orca app when its seal is what makes a credential unreadable', async () => {
    const desktopStore: SecretStore = {
      isEncryptionAvailable: () => true,
      encryptString: (value) =>
        Buffer.concat([Buffer.from('v11'), Buffer.from([0, 255]), Buffer.from(value)]),
      decryptString: () => {
        throw new Error(
          'Error while decrypting the ciphertext provided to safeStorage.decryptString.'
        )
      },
      describeProtectionGap: () => null,
      isSealedByOtherApp: isOrcadSealedSecret
    }
    const readError = (raw: Buffer): Promise<unknown> =>
      readStoredCredentialToken('Linear', raw).catch((error: unknown) => error)
    const sealedByServer = syncStore.encryptString('lin_api_secret')
    const sealedByDesktop = desktopStore.encryptString('lin_api_secret')
    const damagedServerSeal = Buffer.from(sealedByServer)
    damagedServerSeal[damagedServerSeal.length - 1] ^= 1

    for (const [store, foreign, own] of [
      [desktopStore, sealedByServer, sealedByDesktop],
      [syncStore, sealedByDesktop, damagedServerSeal]
    ] as const) {
      setSecretStore(store)
      const foreignError = await readError(foreign)
      expect(foreignError).toBeInstanceOf(CredentialDecryptionError)
      expect(foreignError).toHaveProperty('message', credentialSealedElsewhereMessage('Linear'))
      expect(isIntegrationCredentialDecryptionError(foreignError)).toBe(true)
      expect(linearIssueReadFailureMessage(foreignError)).toBe(
        credentialSealedElsewhereMessage('Linear')
      )
      // Its own damaged seal keeps the original advice.
      expect(await readError(own)).toHaveProperty('message', credentialDecryptionMessage('Linear'))
    }

    // Switched to plaintext, the server still knows its own earlier seal from the desktop's.
    const plaintextStore = createOrcadSecretStore(() => {})
    await plaintextStore.prepare({
      keyDir: dir,
      platform: 'linux',
      env: { ORCA_HEADLESS_SECRET_STORE: 'plaintext' },
      legacyKeyring: null,
      machineIdentity: () => '0123456789abcdef0123456789abcdef'
    })
    expect(plaintextStore.isEncryptionAvailable()).toBe(false)
    setSecretStore(plaintextStore)
    expect(await readError(sealedByServer)).toHaveProperty(
      'message',
      credentialDecryptionMessage('Linear')
    )
    expect(await readError(sealedByDesktop)).toHaveProperty(
      'message',
      credentialSealedElsewhereMessage('Linear')
    )
  })
})
