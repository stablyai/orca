import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import type * as Os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MessageChannel, type MessagePort } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  hasAppEnvironment,
  getAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '#shared/app-lifecycle/app-environment'
import { BackendPortRpc, type BackendPort } from '#shared/backend/backend-port-rpc'
import {
  DESKTOP_SECRETS_SEAL_METHOD,
  DESKTOP_SECRETS_STATUS_METHOD,
  DESKTOP_SECRETS_UNSEAL_METHOD
} from '#shared/backend/desktop-secrets-contract'
import {
  _resetSecretStoreForTests,
  getSecretStore,
  setSecretStore
} from '#shared/secure-storage/secret-store'
import { hardenedDaclSddl } from '#shared/secure-storage/windows-secure-dacl'
import {
  resetWindowsSecurityLoadForTests,
  setWindowsSecurityForTests
} from '#shared/secure-storage/windows-security-addon'
import { createFakeWindowsSecurity } from '#shared/secure-storage/windows-security-addon.test-fixture'
import { createEncryptedAntigravityAccountStore } from '../antigravity/accounts/native-account-store'
import { AntigravityAccountService } from '../antigravity/accounts/native-account-service'
import { harness } from '../antigravity/accounts/native-account-test-fixtures'
import { ElectronSecretStore } from '../host/electron-secret-store'
import { createDesktopSecretsHost, type DesktopSecretsHostDeps } from '../host/desktop-secrets-host'
import {
  PROTECTED_SECRET_SLOT,
  ProtectedSecretPersistence,
  sshPtyOwnerLeaseSecretSlot
} from '../credentials/protected-secret-persistence'
import { hydrateProfileSecretsForLoad } from '../persistence/loading-store/profile-loading/hydrate-profile-secrets'
import {
  LEGACY_OPENCODE_GO_API_KEY_SLOT,
  migrateLegacyOpenCodeGoApiKey,
  retainLegacyOpenCodeGoApiKey
} from '../persistence/loading-store/profile-loading/legacy-opencode-go-api-key-migration'
import { prepareDesktopBackendSecrets } from './desktop-backend-secret-store'

const homeState = vi.hoisted(() => ({ dir: '' }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof Os>()
  return {
    ...actual,
    homedir: () => homeState.dir || actual.homedir()
  }
})

const safeStorage = vi.hoisted(() => ({
  isEncryptionAvailable: () => true,
  isAsyncEncryptionAvailable: async () => true,
  encryptString: vi.fn<(value: string) => Buffer>(),
  decryptString: vi.fn<(cipher: Buffer) => string>(),
  encryptStringAsync: vi.fn<(value: string) => Promise<Buffer>>(),
  decryptStringAsync:
    vi.fn<(cipher: Buffer) => Promise<{ result: string; shouldReEncrypt: boolean }>>()
}))

vi.mock('electron', () => ({
  app: { commandLine: { hasSwitch: () => false } },
  safeStorage
}))

function wrapNodePort(port: MessagePort): BackendPort {
  return {
    postMessage: (message) => port.postMessage(message),
    onMessage: (listener) => {
      port.on('message', listener)
      return () => port.off('message', listener)
    },
    onClose: (listener) => {
      port.on('close', listener)
      return () => port.off('close', listener)
    },
    close: () => port.close()
  }
}

/** Real authenticated encryption (AES-256-GCM) so tests run on genuine opaque ciphertext bytes. */
function createRealAesCipher() {
  const key = randomBytes(32)
  return {
    encrypt(plainText: string): Buffer {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const body = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), body])
    },
    decrypt(sealed: Buffer): string {
      if (sealed.length < 28) {
        throw new Error('truncated ciphertext')
      }
      const iv = sealed.subarray(0, 12)
      const tag = sealed.subarray(12, 28)
      const body = sealed.subarray(28)
      const decipher = createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAuthTag(tag)
      return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8')
    }
  }
}

function createControlPair(deps?: DesktopSecretsHostDeps) {
  const host = createDesktopSecretsHost(deps)
  const { port1, port2 } = new MessageChannel()
  const mainRpc = new BackendPortRpc(wrapNodePort(port1), 'desktop', async (method, params) => {
    if (method === DESKTOP_SECRETS_STATUS_METHOD) {
      return host.status()
    }
    if (method === DESKTOP_SECRETS_SEAL_METHOD) {
      return host.seal(params)
    }
    if (method === DESKTOP_SECRETS_UNSEAL_METHOD) {
      return host.unseal(params)
    }
    throw new Error(`Unsupported method: ${method}`)
  })
  const backendRpc = new BackendPortRpc(wrapNodePort(port2), 'backend-1', async () => null)
  return {
    mainRpc,
    backendRpc,
    close: () => {
      backendRpc.close()
      mainRpc.close()
    }
  }
}

describe('desktop secrets host channel and async Store hydration', () => {
  const closers: (() => void)[] = []

  afterEach(() => {
    while (closers.length > 0) {
      closers.pop()?.()
    }
    _resetSecretStoreForTests()
  })

  it('round-trips real sealed bytes over BackendPortRpc, fails closed on sync calls, and never rewrites ciphertext', async () => {
    const aes = createRealAesCipher()
    let encryptCalls = 0
    const pair = createControlPair({
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async (plainText) => {
        encryptCalls += 1
        return aes.encrypt(plainText)
      },
      decryptStringAsync: async (cipher) => ({
        result: aes.decrypt(cipher),
        shouldReEncrypt: true
      }),
      assessSecretProtection: () => ({ level: 'os', gap: null }),
      isMockKeychain: () => false
    })
    closers.push(pair.close)

    const store = await prepareDesktopBackendSecrets((m, p, s) => pair.backendRpc.call(m, p, s))
    expect(getSecretStore()).toBe(store)
    expect(store.isEncryptionAvailable()).toBe(true)
    expect(store.describeProtectionGap()).toBeNull()
    expect(store.describeSealing()).toEqual({ kind: 'os-keychain' })
    expect(store.mockKeychain()).toBe(false)

    // Sync paths fail closed in the backend utility process.
    expect(() => store.encryptString('top-secret')).toThrow(/async sealing/i)
    expect(() => store.decryptString(Buffer.from('abc'))).toThrow(/async unsealing/i)

    const sealed = await store.encryptStringAsync('session-cookie-secret')
    expect(encryptCalls).toBe(1)
    expect(sealed.toString('utf8')).not.toContain('session-cookie-secret')

    // Even when safeStorage reports shouldReEncrypt=true, unseal never rewrites or re-encrypts.
    const opened = await store.decryptStringAsync(sealed)
    expect(opened).toBe('session-cookie-secret')
    expect(encryptCalls).toBe(1)

    // Tampered ciphertext fails closed without leaking bytes.
    const tampered = Buffer.from(sealed)
    tampered[tampered.length - 1] ^= 0xff
    await expect(store.decryptStringAsync(tampered)).rejects.toThrow('secrets_unseal_failed')
  })

  it('keeps a Windows Antigravity vault readable when switching to the backend and back', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-agy-vault-'))
    const path = join(dir, 'vault')
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    try {
      const security = createFakeWindowsSecurity()
      security.dacls.set(path, hardenedDaclSddl(security.currentUserSid(), false))
      setWindowsSecurityForTests(security)
      const aes = createRealAesCipher()
      safeStorage.encryptString.mockImplementation(aes.encrypt)
      safeStorage.decryptString.mockImplementation(aes.decrypt)
      const { backend } = harness()
      const open = () =>
        new AntigravityAccountService(createEncryptedAntigravityAccountStore(path), backend)

      setSecretStore(new ElectronSecretStore())
      const main = open()
      const id = (await main.addCurrentAccount()).activeAccountId!
      await main.selectAccount(id)
      const before = await readFile(path)
      const pair = createControlPair()
      closers.push(pair.close)
      await prepareDesktopBackendSecrets((m, p, s) => pair.backendRpc.call(m, p, s))
      const service = open()
      expect(await service.listAccounts()).toMatchObject({
        selectedAccountId: id,
        activeAccountId: id
      })
      expect((await readFile(path)).equals(before)).toBe(true)
      await service.renameAccount(id, 'Work')

      setSecretStore(new ElectronSecretStore())
      expect(await open().listAccounts()).toMatchObject({
        selectedAccountId: id,
        accounts: [{ displayName: 'Work', email: 'a@example.invalid' }]
      })
    } finally {
      platform.mockRestore()
      safeStorage.encryptString.mockReset()
      safeStorage.decryptString.mockReset()
      resetWindowsSecurityLoadForTests()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('hydrates all protected Store slots asynchronously without synchronous crypto calls', async () => {
    const aes = createRealAesCipher()
    const pair = createControlPair({
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async (plainText) => aes.encrypt(plainText),
      decryptStringAsync: async (cipher) => ({
        result: aes.decrypt(cipher),
        shouldReEncrypt: false
      }),
      assessSecretProtection: () => ({ level: 'os', gap: null }),
      isMockKeychain: () => false
    })
    closers.push(pair.close)
    await prepareDesktopBackendSecrets((m, p, s) => pair.backendRpc.call(m, p, s))

    const cookieBlob = aes.encrypt('cookie-val').toString('base64')
    const proxyBlob = aes.encrypt('http://proxy.internal:8080').toString('base64')
    const kagiBlob = aes.encrypt('https://kagi.com/search?token=abc').toString('base64')
    const leaseBlob = aes.encrypt('lease-secret-1').toString('base64')
    const legacyApiKey = 'oc_sk_legacy_plaintext_key_123'

    const rawProfile = {
      settings: {
        opencodeSessionCookie: cookieBlob,
        httpProxyUrl: proxyBlob,
        opencodeGoApiKey: legacyApiKey
      },
      ui: {
        browserKagiSessionLink: kagiBlob
      },
      sshPtyConsumerRecoveries: [
        {
          targetId: 'target-1',
          clientInstanceId: 'client-1',
          serverBuildId: 'build-1',
          clientGeneration: 1,
          ownerGeneration: 1,
          ownerLease: leaseBlob
        }
      ]
    }

    const protectedSecrets = new ProtectedSecretPersistence()
    await hydrateProfileSecretsForLoad(protectedSecrets, rawProfile)

    expect(
      protectedSecrets.decryptWithStatus(PROTECTED_SECRET_SLOT.opencodeSessionCookie, cookieBlob)
    ).toEqual({ plaintext: 'cookie-val', status: 'decrypted' })
    expect(
      protectedSecrets.decryptWithStatus(PROTECTED_SECRET_SLOT.httpProxyUrl, proxyBlob)
    ).toEqual({ plaintext: 'http://proxy.internal:8080', status: 'decrypted' })
    expect(
      protectedSecrets.decryptWithStatus(PROTECTED_SECRET_SLOT.browserKagiSessionLink, kagiBlob)
    ).toEqual({ plaintext: 'https://kagi.com/search?token=abc', status: 'decrypted' })
    expect(
      protectedSecrets.decryptWithStatus(sshPtyOwnerLeaseSecretSlot('target-1'), leaseBlob)
    ).toEqual({ plaintext: 'lease-secret-1', status: 'decrypted' })

    // Legacy plaintext opencodeGoApiKey was pre-sealed ahead of retainLegacyOpenCodeGoApiKey,
    // then migrates asynchronously without calling sync decryptString.
    retainLegacyOpenCodeGoApiKey(rawProfile.settings, protectedSecrets)
    const retainedLegacy = protectedSecrets.sealedBlob(LEGACY_OPENCODE_GO_API_KEY_SLOT)
    expect(retainedLegacy).toBeTruthy()
    expect(retainedLegacy).not.toBe(legacyApiKey)

    let savedKey: string | null = null
    await migrateLegacyOpenCodeGoApiKey(protectedSecrets, {
      has: () => false,
      read: () => null,
      save: (key) => {
        savedKey = key
      }
    })
    expect(savedKey).toBe(legacyApiKey)
    expect(protectedSecrets.sealedBlob(LEGACY_OPENCODE_GO_API_KEY_SLOT)).toBeNull()
  })

  it('fails closed when unavailable, retains ciphertext across port death, and recovers after restart', async () => {
    const aes = createRealAesCipher()
    let releasePendingUnseal!: () => void
    const unsealStarted = new Promise<void>((resolve) => {
      releasePendingUnseal = resolve
    })
    let allowFinish!: () => void
    const finishGate = new Promise<void>((resolve) => {
      allowFinish = resolve
    })

    const pair1 = createControlPair({
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async (plainText) => aes.encrypt(plainText),
      decryptStringAsync: async (cipher) => {
        releasePendingUnseal()
        await finishGate
        return { result: aes.decrypt(cipher), shouldReEncrypt: false }
      },
      assessSecretProtection: () => ({ level: 'os', gap: null }),
      isMockKeychain: () => false
    })
    closers.push(pair1.close)

    await prepareDesktopBackendSecrets((m, p, s) => pair1.backendRpc.call(m, p, s))
    const blob = aes.encrypt('survives-restart').toString('base64')
    const protectedSecrets = new ProtectedSecretPersistence()

    // Kill the control port mid-unseal: pending unseal settles cleanly and ciphertext stays sealed.
    const pendingHydration = protectedSecrets.unsealAhead([
      { slot: PROTECTED_SECRET_SLOT.opencodeSessionCookie, ciphertext: blob }
    ])
    await unsealStarted
    pair1.close()
    allowFinish()
    await pendingHydration

    expect(
      protectedSecrets.decryptWithStatus(PROTECTED_SECRET_SLOT.opencodeSessionCookie, blob)
    ).toEqual({ plaintext: '', status: 'unavailable' })
    expect(protectedSecrets.sealedBlob(PROTECTED_SECRET_SLOT.opencodeSessionCookie)).toBe(blob)

    // After backend restart on a fresh control port, the same sealed bytes open cleanly.
    const pair2 = createControlPair({
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async (plainText) => aes.encrypt(plainText),
      decryptStringAsync: async (cipher) => ({
        result: aes.decrypt(cipher),
        shouldReEncrypt: false
      }),
      assessSecretProtection: () => ({ level: 'os', gap: null }),
      isMockKeychain: () => false
    })
    closers.push(pair2.close)

    await prepareDesktopBackendSecrets((m, p, s) => pair2.backendRpc.call(m, p, s))
    const recoveredSecrets = new ProtectedSecretPersistence()
    await recoveredSecrets.unsealAhead([
      { slot: PROTECTED_SECRET_SLOT.opencodeSessionCookie, ciphertext: blob }
    ])
    expect(
      recoveredSecrets.decryptWithStatus(PROTECTED_SECRET_SLOT.opencodeSessionCookie, blob)
    ).toEqual({ plaintext: 'survives-restart', status: 'decrypted' })
  })

  it('drops stale in-flight unseal and refreshStatus results when superseded while waiting', async () => {
    const aes = createRealAesCipher()
    let unsealStartedResolve!: () => void
    const unsealStarted = new Promise<void>((resolve) => {
      unsealStartedResolve = resolve
    })
    let finishFirstUnseal!: () => void
    const firstUnsealGate = new Promise<void>((resolve) => {
      finishFirstUnseal = resolve
    })
    let gateNextStatus = false
    let failNextStatus = false
    let finishFirstStatus!: () => void
    const firstStatusGate = new Promise<void>((resolve) => {
      finishFirstStatus = resolve
    })

    const pair = createControlPair({
      isAsyncEncryptionAvailable: async () => {
        if (gateNextStatus) {
          gateNextStatus = false
          await firstStatusGate
          return false
        }
        if (failNextStatus) {
          failNextStatus = false
          throw new Error('secrets_unavailable: transient probe failure')
        }
        return true
      },
      encryptStringAsync: async (plainText) => aes.encrypt(plainText),
      decryptStringAsync: async (cipher) => {
        unsealStartedResolve()
        await firstUnsealGate
        return { result: aes.decrypt(cipher), shouldReEncrypt: false }
      },
      assessSecretProtection: () => ({ level: 'os', gap: null }),
      isMockKeychain: () => false
    })
    closers.push(pair.close)

    const store = await prepareDesktopBackendSecrets((m, p, s) => pair.backendRpc.call(m, p, s))
    const blob = aes.encrypt('old-secret').toString('base64')
    const protectedSecrets = new ProtectedSecretPersistence()

    // Clear the slot while unsealAhead is actually in flight; stale plaintext must not publish.
    const unsealPromise = protectedSecrets.unsealAhead([
      { slot: PROTECTED_SECRET_SLOT.opencodeSessionCookie, ciphertext: blob }
    ])
    await unsealStarted
    protectedSecrets.removeRetainedBlob(PROTECTED_SECRET_SLOT.opencodeSessionCookie)
    finishFirstUnseal()
    await unsealPromise

    // Since stale unseal was discarded, decryptWithStatus falls through to sync decryptString (which fails closed).
    expect(
      protectedSecrets.decryptWithStatus(PROTECTED_SECRET_SLOT.opencodeSessionCookie, blob)
    ).toEqual({ plaintext: '', status: 'failed' })

    // Older refreshStatus resolving after a newer one must not overwrite newer status.
    gateNextStatus = true
    const staleRefresh = store.refreshStatus()
    const newerRefresh = store.refreshStatus()
    await newerRefresh
    expect(store.isEncryptionAvailable()).toBe(true)
    finishFirstStatus()
    await staleRefresh
    expect(store.isEncryptionAvailable()).toBe(true)

    // A newer refreshStatus that fails must not block an earlier in-flight refresh from applying.
    let finishRecoveryStatus!: () => void
    const recoveryGate = new Promise<void>((resolve) => {
      finishRecoveryStatus = resolve
    })
    const pairRecovery = createControlPair({
      isAsyncEncryptionAvailable: async () => {
        if (gateNextStatus) {
          gateNextStatus = false
          await recoveryGate
          return false
        }
        if (failNextStatus) {
          failNextStatus = false
          throw new Error('secrets_unavailable: transient probe failure')
        }
        return true
      },
      encryptStringAsync: async (plainText) => aes.encrypt(plainText),
      decryptStringAsync: async (cipher) => ({
        result: aes.decrypt(cipher),
        shouldReEncrypt: false
      }),
      assessSecretProtection: () => ({ level: 'os', gap: null }),
      isMockKeychain: () => false
    })
    closers.push(pairRecovery.close)
    const recoveryStore = await prepareDesktopBackendSecrets((m, p, s) =>
      pairRecovery.backendRpc.call(m, p, s)
    )
    gateNextStatus = true
    const olderSuccess = recoveryStore.refreshStatus()
    failNextStatus = true
    const newerFailure = recoveryStore.refreshStatus()
    await expect(newerFailure).rejects.toThrow('secrets_unavailable')
    finishRecoveryStatus()
    await olderSuccess
    expect(recoveryStore.isEncryptionAvailable()).toBe(false)
  })

  it('round-trips all four stored-key stores and readability across main and backend, and fails closed on a lost port', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-stored-keys-'))
    const userData = join(dir, 'user-data')
    const previousEnv = hasAppEnvironment() ? getAppEnvironment() : null
    homeState.dir = dir
    setAppEnvironment({
      getPath: () => userData,
      getAppPath: () => dir,
      getVersion: () => '0.0.0-test',
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    } satisfies AppEnvironment)

    const syncAes = createRealAesCipher()
    safeStorage.encryptString.mockImplementation(syncAes.encrypt)
    safeStorage.decryptString.mockImplementation(syncAes.decrypt)
    // Distinct async cipher proves stored keys use main's electron-sync format.
    const wrongAsyncAes = createRealAesCipher()
    safeStorage.encryptStringAsync.mockImplementation(async (v) => wrongAsyncAes.encrypt(v))
    safeStorage.decryptStringAsync.mockImplementation(async (c) => ({
      result: wrongAsyncAes.decrypt(c),
      shouldReEncrypt: false
    }))

    const loadStores = async () => {
      vi.resetModules()
      const [apiKeyStore, miniMaxStore, zcodeStore, agyStore, readability] = await Promise.all([
        import('../credentials/encrypted-api-key-file-store'),
        import('../minimax/minimax-cookie-store'),
        import('../zcode/zcode-plan-api-key-store'),
        import('../antigravity/chat/antigravity-chat-api-key-store'),
        import('../credentials/saved-credential-readability')
      ])
      const deepSeek = apiKeyStore.createEncryptedApiKeyFileStore({
        fileName: 'deepseek-api-key.enc',
        envelopePrefix: 'orca-deepseek-api-key:v1:',
        providerLabel: 'DeepSeek',
        logScope: 'deepseek'
      })
      return { deepSeek, miniMaxStore, zcodeStore, agyStore, readability }
    }

    try {
      // 1. Save in normal mode (ElectronSecretStore).
      setSecretStore(new ElectronSecretStore())
      const normalA = await loadStores()
      await normalA.deepSeek.save('ds-main-key')
      await normalA.miniMaxStore.saveMiniMaxSessionCookie('Cookie: mm=main-cookie')
      await normalA.zcodeStore.saveZcodePlanApiKey('zc-main-key')
      await normalA.agyStore.saveAntigravityChatApiKey('agy-main-key')

      // 2. Switch to backend mode: read keys sealed by main, verify readability, and rotate all four.
      const pair = createControlPair()
      closers.push(pair.close)
      await prepareDesktopBackendSecrets((m, p, s) => pair.backendRpc.call(m, p, s))

      const backend = await loadStores()
      expect(await backend.deepSeek.read()).toBe('ds-main-key')
      expect(await backend.miniMaxStore.readMiniMaxSessionCookie()).toBe('Cookie: mm=main-cookie')
      expect(await backend.zcodeStore.readZcodePlanApiKey()).toBe('zc-main-key')
      expect(await backend.agyStore.readAntigravityChatApiKey()).toBe('agy-main-key')

      expect(
        await backend.readability.savedCredentialUnreadable(backend.deepSeek.envelopeFile())
      ).toBeUndefined()
      expect(
        await backend.readability.savedCredentialUnreadable({
          path: backend.miniMaxStore.getMiniMaxCookiePath(),
          envelopePrefix: backend.miniMaxStore.COOKIE_ENVELOPE_PREFIX,
          legacyRaw: true
        })
      ).toBeUndefined()
      expect(
        await backend.readability.savedCredentialUnreadable({
          path: backend.zcodeStore.getZcodePlanApiKeyPath(),
          envelopePrefix: backend.zcodeStore.API_KEY_ENVELOPE_PREFIX
        })
      ).toBeUndefined()

      // A foreign-sealed envelope is still classified as sealed-elsewhere when the backend store is healthy.
      const foreignPath = join(dir, '.orca', 'foreign-key.enc')
      await writeFile(
        foreignPath,
        `orca-foreign:v1:encrypted:${wrongAsyncAes.encrypt('other-app').toString('base64')}`,
        'utf8'
      )
      expect(
        await backend.readability.savedCredentialUnreadable({
          path: foreignPath,
          envelopePrefix: 'orca-foreign:v1:'
        })
      ).toBe('sealed-elsewhere')

      await backend.deepSeek.save('ds-backend-key')
      await backend.miniMaxStore.saveMiniMaxSessionCookie('Cookie: mm=backend-cookie')
      await backend.zcodeStore.saveZcodePlanApiKey('zc-backend-key')
      await backend.agyStore.saveAntigravityChatApiKey('agy-backend-key')

      // Snapshot raw on-disk bytes before simulating a lost control port.
      const deepSeekPath = backend.deepSeek.envelopeFile().path
      const miniMaxPath = backend.miniMaxStore.getMiniMaxCookiePath()
      const zcodePath = backend.zcodeStore.getZcodePlanApiKeyPath()
      const agyPath = join(userData, 'antigravity-chat', 'gemini-api-key.enc')
      const [deepSeekBefore, miniMaxBefore, zcodeBefore, agyBefore] = await Promise.all([
        readFile(deepSeekPath, 'utf8'),
        readFile(miniMaxPath, 'utf8'),
        readFile(zcodePath, 'utf8'),
        readFile(agyPath, 'utf8')
      ])

      // 3. Lost control port: never reads as "no key", never classifies healthy key as sealed-elsewhere,
      // and never writes plaintext or overwrites the existing sealed bytes.
      pair.close()
      const disconnectedBackend = await loadStores()
      await expect(disconnectedBackend.deepSeek.read()).rejects.toThrow(/Orca disconnected/)
      await expect(disconnectedBackend.miniMaxStore.readMiniMaxSessionCookie()).rejects.toThrow(
        /Orca disconnected/
      )
      await expect(disconnectedBackend.zcodeStore.readZcodePlanApiKey()).rejects.toThrow(
        /Orca disconnected/
      )
      await expect(disconnectedBackend.agyStore.readAntigravityChatApiKey()).rejects.toThrow(
        /Orca disconnected/
      )

      expect(
        await disconnectedBackend.readability.savedCredentialUnreadable(
          disconnectedBackend.deepSeek.envelopeFile()
        )
      ).toBe('unreadable')

      await expect(disconnectedBackend.deepSeek.save('ds-should-not-write')).rejects.toThrow(
        /Orca disconnected/
      )
      await expect(
        disconnectedBackend.miniMaxStore.saveMiniMaxSessionCookie('Cookie: mm=should-not-write')
      ).rejects.toThrow(/Orca disconnected/)
      await expect(
        disconnectedBackend.zcodeStore.saveZcodePlanApiKey('zc-should-not-write')
      ).rejects.toThrow(/Orca disconnected/)
      await expect(
        disconnectedBackend.agyStore.saveAntigravityChatApiKey('agy-should-not-write')
      ).rejects.toThrow(/Orca disconnected/)

      const [deepSeekAfter, miniMaxAfter, zcodeAfter, agyAfter] = await Promise.all([
        readFile(deepSeekPath, 'utf8'),
        readFile(miniMaxPath, 'utf8'),
        readFile(zcodePath, 'utf8'),
        readFile(agyPath, 'utf8')
      ])
      expect(deepSeekAfter).toBe(deepSeekBefore)
      expect(miniMaxAfter).toBe(miniMaxBefore)
      expect(zcodeAfter).toBe(zcodeBefore)
      expect(agyAfter).toBe(agyBefore)
      expect(deepSeekAfter).not.toContain('plaintext:')
      expect(miniMaxAfter).not.toContain('plaintext:')
      expect(zcodeAfter).not.toContain('plaintext:')
      expect(agyAfter).not.toContain('should-not-write')

      // 4. Switch back to normal mode: all four keys sealed by backend open cleanly in main.
      setSecretStore(new ElectronSecretStore())
      const normalB = await loadStores()
      expect(await normalB.deepSeek.read()).toBe('ds-backend-key')
      expect(await normalB.miniMaxStore.readMiniMaxSessionCookie()).toBe(
        'Cookie: mm=backend-cookie'
      )
      expect(await normalB.zcodeStore.readZcodePlanApiKey()).toBe('zc-backend-key')
      expect(await normalB.agyStore.readAntigravityChatApiKey()).toBe('agy-backend-key')
      expect(
        await normalB.readability.savedCredentialUnreadable(normalB.deepSeek.envelopeFile())
      ).toBeUndefined()
      expect(
        await normalB.readability.savedCredentialUnreadable({
          path: normalB.miniMaxStore.getMiniMaxCookiePath(),
          envelopePrefix: normalB.miniMaxStore.COOKIE_ENVELOPE_PREFIX,
          legacyRaw: true
        })
      ).toBeUndefined()
      expect(
        await normalB.readability.savedCredentialUnreadable({
          path: normalB.zcodeStore.getZcodePlanApiKeyPath(),
          envelopePrefix: normalB.zcodeStore.API_KEY_ENVELOPE_PREFIX
        })
      ).toBeUndefined()

      // 5. Legacy raw MiniMax cookie (no envelope) sealed by main opens in backend mode and fails closed on lost port.
      await writeFile(miniMaxPath, syncAes.encrypt('Cookie: mm=legacy-raw'))
      const legacyPair = createControlPair()
      closers.push(legacyPair.close)
      await prepareDesktopBackendSecrets((m, p, s) => legacyPair.backendRpc.call(m, p, s))
      const legacyBackend = await loadStores()
      expect(await legacyBackend.miniMaxStore.readMiniMaxSessionCookie()).toBe(
        'Cookie: mm=legacy-raw'
      )
      legacyPair.close()
      const legacyDisconnected = await loadStores()
      await expect(legacyDisconnected.miniMaxStore.readMiniMaxSessionCookie()).rejects.toThrow(
        /Orca disconnected/
      )

      // 6. A clear landing while an async Antigravity save waits on the port keeps the key cleared.
      let releaseSeal!: () => void
      const sealGate = new Promise<void>((resolve) => {
        releaseSeal = resolve
      })
      let sealStartedResolve!: () => void
      const sealStarted = new Promise<void>((resolve) => {
        sealStartedResolve = resolve
      })
      const gatedHost = createDesktopSecretsHost()
      const { port1, port2 } = new MessageChannel()
      const gatedMainRpc = new BackendPortRpc(
        wrapNodePort(port1),
        'desktop',
        async (method, params) => {
          if (method === DESKTOP_SECRETS_STATUS_METHOD) {
            return gatedHost.status()
          }
          if (method === DESKTOP_SECRETS_SEAL_METHOD) {
            sealStartedResolve()
            await sealGate
            return gatedHost.seal(params)
          }
          if (method === DESKTOP_SECRETS_UNSEAL_METHOD) {
            return gatedHost.unseal(params)
          }
          throw new Error(`Unsupported method: ${method}`)
        }
      )
      const gatedBackendRpc = new BackendPortRpc(wrapNodePort(port2), 'backend-1', async () => null)
      closers.push(() => {
        gatedBackendRpc.close()
        gatedMainRpc.close()
      })
      await prepareDesktopBackendSecrets((m, p, s) => gatedBackendRpc.call(m, p, s))
      const orderingBackend = await loadStores()
      const pendingSave = orderingBackend.agyStore.saveAntigravityChatApiKey('agy-superseded')
      await sealStarted
      const pendingClear = orderingBackend.agyStore.clearAntigravityChatApiKey()
      releaseSeal()
      await Promise.all([pendingSave, pendingClear])
      expect(await orderingBackend.agyStore.hasAntigravityChatApiKey()).toBe(false)
      expect(await orderingBackend.agyStore.readAntigravityChatApiKey()).toBeNull()
    } finally {
      homeState.dir = ''
      if (previousEnv) {
        setAppEnvironment(previousEnv)
      } else {
        Reflect.deleteProperty(globalThis, Symbol.for('orca.host.appEnvironment'))
      }
      safeStorage.encryptString.mockReset()
      safeStorage.decryptString.mockReset()
      safeStorage.encryptStringAsync.mockReset()
      safeStorage.decryptStringAsync.mockReset()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
