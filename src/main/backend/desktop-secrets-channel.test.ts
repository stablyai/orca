import {
  setRequireOsBackedCredentialProtectionResolver,
  _resetRequireOsBackedCredentialProtectionForTests,
  resolveCredentialSaveSealing
} from '../../shared/secure-storage/credential-protection-requirement'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MessageChannel, type MessagePort } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BackendPortRpc, type BackendPort } from '../../shared/backend/backend-port-rpc'
import {
  DESKTOP_SECRETS_SEAL_METHOD,
  DESKTOP_SECRETS_STATUS_METHOD,
  DESKTOP_SECRETS_UNSEAL_METHOD
} from '../../shared/backend/desktop-secrets-contract'
import {
  _resetSecretStoreForTests,
  getSecretStore,
  setSecretStore
} from '../../shared/secure-storage/secret-store'
import {
  readStoredCredentialToken,
  writeEncryptedCredential
} from '../credentials/integration-credential-file'
import { createDesktopSecretsHost, type DesktopSecretsHostDeps } from '../host/desktop-secrets-host'
import { ElectronSecretStore } from '../host/electron-secret-store'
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

const safeStorage = vi.hoisted(() => ({
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'gnome_libsecret',
  isSyncEncryptionAvailable: () => true,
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
    _resetRequireOsBackedCredentialProtectionForTests()
    _resetSecretStoreForTests()
  })

  it('uses available encryption with an unknown backend only when protection is optional', async () => {
    const pair = createControlPair({
      isSyncEncryptionAvailable: () => true,
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async (text) => Buffer.from(text),
      decryptStringAsync: async (data) => ({ result: data.toString(), shouldReEncrypt: false }),
      assessSecretProtection: () => ({
        level: 'unavailable',
        gap: 'unknown backend',
        unknownBackend: true
      }),
      isMockKeychain: () => false
    })
    closers.push(pair.close)
    const store = await prepareDesktopBackendSecrets((method, params, signal) =>
      pair.backendRpc.call(method, params, signal)
    )
    setSecretStore(store)
    setRequireOsBackedCredentialProtectionResolver(() => false)
    expect(resolveCredentialSaveSealing('electron-sync').seal).toBe(true)
    expect(store.describeProtectionGap()).toBeNull()
    expect(store.describeSealing()).toEqual({ kind: 'os-keychain' })
    setRequireOsBackedCredentialProtectionResolver(() => true)
    expect(store.describeProtectionGap()).toBe('unknown backend')
    expect(resolveCredentialSaveSealing('electron-sync').refusal).toContain(
      'OS-backed protection is required'
    )
  })

  it('reads integration credential files across desktop owners in both directions', async () => {
    const syncCipher = createRealAesCipher()
    const asyncCipher = createRealAesCipher()
    safeStorage.encryptString.mockImplementation(syncCipher.encrypt)
    safeStorage.decryptString.mockImplementation(syncCipher.decrypt)
    safeStorage.encryptStringAsync.mockImplementation(async (token) => asyncCipher.encrypt(token))
    safeStorage.decryptStringAsync.mockImplementation(async (cipher) => ({
      result: asyncCipher.decrypt(cipher),
      shouldReEncrypt: false
    }))
    const pair = createControlPair()
    closers.push(pair.close)
    const folder = await mkdtemp(join(tmpdir(), 'orca-integration-'))
    try {
      const path = join(folder, 'jira.enc')
      const backend = await prepareDesktopBackendSecrets((method, params, signal) =>
        pair.backendRpc.call(method, params, signal)
      )
      await writeEncryptedCredential('Jira', path, 'backend-fixture')
      setSecretStore(new ElectronSecretStore())
      await expect(readStoredCredentialToken('Jira', await readFile(path))).resolves.toBe(
        'backend-fixture'
      )

      await writeEncryptedCredential('Jira', path, 'main-fixture')
      setSecretStore(backend)
      await expect(readStoredCredentialToken('Jira', await readFile(path))).resolves.toBe(
        'main-fixture'
      )
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })

  it('round-trips real sealed bytes over BackendPortRpc, fails closed on sync calls, and never rewrites ciphertext', async () => {
    const aes = createRealAesCipher()
    let encryptCalls = 0
    const pair = createControlPair({
      isSyncEncryptionAvailable: () => true,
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

  it('hydrates all protected Store slots asynchronously without synchronous crypto calls', async () => {
    const aes = createRealAesCipher()
    const pair = createControlPair({
      isSyncEncryptionAvailable: () => true,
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
      isSyncEncryptionAvailable: () => true,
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
      isSyncEncryptionAvailable: () => true,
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
      isSyncEncryptionAvailable: () => true,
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
      isSyncEncryptionAvailable: () => true,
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
})
