import { describe, expect, it, vi } from 'vitest'
import { verifyDeviceProof } from '../../../src/shared/remote-runtime/pairing/device-key-proof'
import { RegisterDeviceKeyParamsSchema } from '../../../src/shared/remote-runtime/pairing/device-key-registration-contract'
import {
  DEVICE_KEY_RUNTIME_CAPABILITY,
  DEVICE_LABEL_REFRESH_RUNTIME_CAPABILITY,
  REGISTER_DEVICE_KEY_METHOD
} from '../../../src/shared/remote-runtime/pairing/device-key-capability'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import { watchHostDeviceKeyMigration } from './mobile-host-device-key-migration'

vi.mock('expo-crypto', () => ({
  getRandomBytes: (length: number) =>
    Uint8Array.from({ length }, (_, index) => (index * 37 + 11) & 0xff),
  getRandomValues: <T extends Uint8Array>(array: T): T => {
    for (let index = 0; index < array.length; index += 1) {
      array[index] = (index * 37 + 11) & 0xff
    }
    return array
  }
}))

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => {}),
    removeItem: vi.fn(async () => {})
  }
}))

vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 2,
  getItemAsync: vi.fn(async () => null),
  setItemAsync: vi.fn(async () => {}),
  deleteItemAsync: vi.fn(async () => {})
}))

const mockExpoConstants = vi.hoisted((): { deviceName?: string } => ({
  deviceName: "Test User's iPhone"
}))
const mockPlatform = vi.hoisted((): { OS: string; constants: Record<string, unknown> } => ({
  OS: 'ios',
  constants: { interfaceIdiom: 'phone' }
}))

vi.mock('expo-constants', () => ({
  default: mockExpoConstants
}))

vi.mock('react-native', () => ({
  Platform: mockPlatform
}))

import {
  generateMobileDeviceKeyPair,
  isMigratedDeviceToken,
  migratedDeviceTokenFor,
  signMobileDeviceProof
} from '../host-credentials/mobile-device-key'
import { resolveMobileDeviceLabel } from '../host-credentials/mobile-device-label'
import { registerFreshMobileDeviceKey } from './mobile-device-key-registration'
import { formatHostKeyFingerprint, resolvePairingPeerIdentity } from './pairing-peer-identity'
import {
  activateHostDeviceKey,
  evictHostDeviceKeyCache,
  readActiveHostDeviceKey
} from '../host-credentials/host-device-key-store'
import {
  clearMobileDeviceKeyBearerFallback,
  prepareMobileDeviceKeyAuthSession
} from '../transport/encryption/mobile-device-key-auth-session'
import { PairedE2EEAuthenticationError as MobileE2EEAuthenticationError } from '../../../src/shared/remote-runtime/relay/client/paired-e2ee-v2-physical-channel'

const TRANSCRIPT_HASH_B64 = Buffer.alloc(32, 0x42).toString('base64')
const OTHER_TRANSCRIPT_HASH_B64 = Buffer.alloc(32, 0x99).toString('base64')

describe('mobile Ed25519 device key proofs and peer identity', () => {
  it('generates Ed25519 proofs accepted by desktop verifyDeviceProof and bound to purpose + transcript', () => {
    const pair = generateMobileDeviceKeyPair()
    const registerProof = signMobileDeviceProof(pair.secretKeyB64, 'register', TRANSCRIPT_HASH_B64)
    const authProof = signMobileDeviceProof(pair.secretKeyB64, 'auth', TRANSCRIPT_HASH_B64)

    expect(
      verifyDeviceProof({
        devicePublicKeyB64: pair.publicKeyB64,
        deviceProofB64: registerProof,
        purpose: 'register',
        transcriptHashB64: TRANSCRIPT_HASH_B64
      })
    ).toBe(true)
    expect(
      verifyDeviceProof({
        devicePublicKeyB64: pair.publicKeyB64,
        deviceProofB64: authProof,
        purpose: 'auth',
        transcriptHashB64: TRANSCRIPT_HASH_B64
      })
    ).toBe(true)
    // Wrong purpose and replayed transcript must fail verification.
    expect(
      verifyDeviceProof({
        devicePublicKeyB64: pair.publicKeyB64,
        deviceProofB64: registerProof,
        purpose: 'auth',
        transcriptHashB64: TRANSCRIPT_HASH_B64
      })
    ).toBe(false)
    expect(
      verifyDeviceProof({
        devicePublicKeyB64: pair.publicKeyB64,
        deviceProofB64: authProof,
        purpose: 'auth',
        transcriptHashB64: OTHER_TRANSCRIPT_HASH_B64
      })
    ).toBe(false)
    expect(resolveMobileDeviceLabel()).toBe("Test User's iPhone")
    expect(isMigratedDeviceToken(migratedDeviceTokenFor('dev-1'))).toBe(true)
    expect(isMigratedDeviceToken('raw-bearer-token')).toBe(false)
  })

  it('caps long names without splitting emoji and falls back when Expo deviceName is generic', () => {
    try {
      mockExpoConstants.deviceName = `${'a'.repeat(63)}\u{1F600}tail`
      expect(resolveMobileDeviceLabel()).toBe('a'.repeat(63))

      mockExpoConstants.deviceName = 'Unknown'
      mockPlatform.OS = 'ios'
      mockPlatform.constants = { interfaceIdiom: 'pad' }
      expect(resolveMobileDeviceLabel()).toBe('iPad')

      mockExpoConstants.deviceName = 'Android'
      mockPlatform.OS = 'android'
      mockPlatform.constants = { Model: 'Pixel 9 Pro' }
      expect(resolveMobileDeviceLabel()).toBe('Pixel 9 Pro')

      mockExpoConstants.deviceName = 'iPhone'
      mockPlatform.OS = 'ios'
      mockPlatform.constants = { interfaceIdiom: 'pad' }
      expect(resolveMobileDeviceLabel()).toBe('iPad')
    } finally {
      mockExpoConstants.deviceName = "Test User's iPhone"
      mockPlatform.OS = 'ios'
      mockPlatform.constants = { interfaceIdiom: 'phone' }
    }
  })

  it('refreshes active-key labels only on key-authenticated capable hosts and skips bearer fallback', async () => {
    const olderHostId = 'host-older-no-refresh'
    const newerHostId = 'host-capable-refresh'
    const keyPair = generateMobileDeviceKeyPair()
    evictHostDeviceKeyCache(olderHostId)
    evictHostDeviceKeyCache(newerHostId)
    await activateHostDeviceKey(olderHostId, keyPair, 'older-device')
    await activateHostDeviceKey(newerHostId, keyPair, 'newer-device')

    // Older host lacking DEVICE_LABEL_REFRESH_RUNTIME_CAPABILITY must not receive registerDeviceKey.
    const olderMethods: string[] = []
    const stopOlder = watchHostDeviceKeyMigration(olderHostId, {
      getState: () => 'connected',
      getTranscriptHashB64: () => TRANSCRIPT_HASH_B64,
      isDeviceKeyAuthenticated: () => true,
      onStateChange: () => () => {},
      sendRequest: async (method) => {
        olderMethods.push(method)
        return {
          id: 'status',
          ok: true,
          result: { capabilities: [DEVICE_KEY_RUNTIME_CAPABILITY] }
        }
      }
    })
    await vi.waitFor(() => {
      expect(olderMethods).toEqual(['status.get'])
    })
    stopOlder()

    // Active key on a bearer fallback session must not call status.get/registerDeviceKey until key-authenticated.
    let keyAuth = false
    let notifyNewer: (state: ConnectionState) => void = () => {}
    const newerMethods: string[] = []
    const refreshedLabels: string[] = []
    const stopNewer = watchHostDeviceKeyMigration(newerHostId, {
      getState: () => 'connected',
      getTranscriptHashB64: () => TRANSCRIPT_HASH_B64,
      isDeviceKeyAuthenticated: () => keyAuth,
      onStateChange: (listener) => {
        notifyNewer = listener
        return () => {
          notifyNewer = () => {}
        }
      },
      sendRequest: async (method, params) => {
        newerMethods.push(method)
        if (method === 'status.get') {
          return {
            id: 'status',
            ok: true,
            result: {
              capabilities: [DEVICE_KEY_RUNTIME_CAPABILITY, DEVICE_LABEL_REFRESH_RUNTIME_CAPABILITY]
            }
          }
        }
        const parsed = RegisterDeviceKeyParamsSchema.parse(params)
        expect(parsed.devicePublicKeyB64).toBe(keyPair.publicKeyB64)
        expect(
          verifyDeviceProof({
            ...parsed,
            purpose: 'register',
            transcriptHashB64: TRANSCRIPT_HASH_B64
          })
        ).toBe(true)
        if (parsed.deviceLabel) {
          refreshedLabels.push(parsed.deviceLabel)
        }
        return {
          id: 'register',
          ok: true,
          result: { deviceId: 'newer-device', credentialRevision: 0 }
        }
      }
    })
    try {
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(newerMethods).toEqual([])

      keyAuth = true
      notifyNewer('connected')
      await vi.waitFor(() => {
        expect(refreshedLabels).toEqual(["Test User's iPhone"])
      })
      expect(newerMethods).toEqual(['status.get', REGISTER_DEVICE_KEY_METHOD])

      // A new logical client with the already-reported (deviceId, label) sends zero RPCs.
      const repeatMethods: string[] = []
      const stopRepeat = watchHostDeviceKeyMigration(newerHostId, {
        getState: () => 'connected',
        getTranscriptHashB64: () => TRANSCRIPT_HASH_B64,
        isDeviceKeyAuthenticated: () => true,
        onStateChange: () => () => {},
        sendRequest: async (method) => {
          repeatMethods.push(method)
          return { id: 'unexpected', ok: false, error: { code: 'unexpected', message: method } }
        }
      })
      await new Promise((resolve) => setTimeout(resolve, 0))
      stopRepeat()
      expect(repeatMethods).toEqual([])
    } finally {
      stopNewer()
      evictHostDeviceKeyCache(olderHostId)
      evictHostDeviceKeyCache(newerHostId)
    }
  })

  it('recovers migration across an overlapping logical cutover', async () => {
    const cutoverHostId = 'host-cutover-migration'
    evictHostDeviceKeyCache(cutoverHostId)
    let markFirstStatusStarted: () => void = () => {}
    const firstStatusStarted = new Promise<void>((resolve) => {
      markFirstStatusStarted = resolve
    })
    let rejectPrevious: (error: Error) => void = () => {}
    const previous = new Promise<RpcResponse>((_resolve, reject) => {
      rejectPrevious = reject
    })
    let firstStatus = true
    let notifyState: (state: ConnectionState) => void = () => {}
    const stopCutover = watchHostDeviceKeyMigration(cutoverHostId, {
      getState: () => 'connected',
      getTranscriptHashB64: () => TRANSCRIPT_HASH_B64,
      isDeviceKeyAuthenticated: () => false,
      onStateChange: (listener) => {
        notifyState = listener
        return () => {
          notifyState = () => {}
        }
      },
      sendRequest: async (method, params) => {
        if (method === 'status.get') {
          if (firstStatus) {
            firstStatus = false
            markFirstStatusStarted()
            return previous
          }
          return {
            id: 'status',
            ok: true,
            result: { capabilities: [DEVICE_KEY_RUNTIME_CAPABILITY] }
          }
        }
        const registration = RegisterDeviceKeyParamsSchema.parse(params)
        expect(
          verifyDeviceProof({
            ...registration,
            purpose: 'register',
            transcriptHashB64: TRANSCRIPT_HASH_B64
          })
        ).toBe(true)
        return {
          id: 'register',
          ok: true,
          result: { deviceId: 'connected-phone', credentialRevision: 0 }
        }
      }
    })
    try {
      await firstStatusStarted
      notifyState('connected')
      rejectPrevious(new Error('Previous session closed'))
      await vi.waitFor(async () => {
        expect(await readActiveHostDeviceKey(cutoverHostId)).toMatchObject({
          state: 'active',
          deviceId: 'connected-phone'
        })
      })
    } finally {
      stopCutover()
      evictHostDeviceKeyCache(cutoverHostId)
    }
  })

  it('registers a fresh Ed25519 device key with verifiable proof and falls back cleanly when unsupported', async () => {
    const sendRequest = vi.fn(async (method: string, params?: unknown) => {
      expect(method).toBe(REGISTER_DEVICE_KEY_METHOD)
      expect(params && typeof params === 'object').toBe(true)
      const hasFields =
        params !== null &&
        typeof params === 'object' &&
        'devicePublicKeyB64' in params &&
        typeof params.devicePublicKeyB64 === 'string' &&
        'deviceProofB64' in params &&
        typeof params.deviceProofB64 === 'string' &&
        'deviceLabel' in params &&
        typeof params.deviceLabel === 'string'
      expect(hasFields).toBe(true)
      if (hasFields) {
        expect(
          verifyDeviceProof({
            devicePublicKeyB64: params.devicePublicKeyB64,
            deviceProofB64: params.deviceProofB64,
            purpose: 'register',
            transcriptHashB64: TRANSCRIPT_HASH_B64
          })
        ).toBe(true)
        expect(params.deviceLabel).toBe("Test User's iPhone")
      }
      return { id: '1', ok: true as const, result: { deviceId: 'fork-123', credentialRevision: 0 } }
    })

    const registered = await registerFreshMobileDeviceKey({
      client: { sendRequest, getTranscriptHashB64: () => TRANSCRIPT_HASH_B64 },
      capabilities: [DEVICE_KEY_RUNTIME_CAPABILITY]
    })
    expect(registered?.deviceId).toBe('fork-123')
    expect(sendRequest).toHaveBeenCalledTimes(1)

    // Host without pairing.device-key.v1 must skip RPC and return null.
    sendRequest.mockClear()
    const unsupported = await registerFreshMobileDeviceKey({
      client: { sendRequest, getTranscriptHashB64: () => TRANSCRIPT_HASH_B64 },
      capabilities: []
    })
    expect(unsupported).toBeNull()
    expect(sendRequest).not.toHaveBeenCalled()
  })

  it('formats a deterministic host key fingerprint and redacts endpoint credentials/queries', () => {
    const publicKeyB64 = Buffer.alloc(32, 0xab).toString('base64')
    const fingerprint = formatHostKeyFingerprint(publicKeyB64)
    expect(fingerprint).toMatch(/^[0-9A-F]{4} [0-9A-F]{4} [0-9A-F]{4} [0-9A-F]{4}$/)
    expect(formatHostKeyFingerprint('not-a-key')).toBeNull()

    const identity = resolvePairingPeerIdentity({
      v: 2,
      endpoint: 'ws://192.168.1.42:48321/rpc?secret=do-not-show',
      deviceToken: 'secret-token',
      publicKeyB64
    })
    expect(identity).toEqual({
      endpointHost: '192.168.1.42:48321',
      fingerprint,
      usesRelay: false
    })
  })

  it('latches bearer fallback across dials on key rejection, retries on registry_unavailable, and guards unloaded migrated keys', async () => {
    const hostId = 'host-fallback-test'
    clearMobileDeviceKeyBearerFallback(hostId)
    evictHostDeviceKeyCache(hostId)

    // Unloaded key with an already-scrubbed token must not dial with the migrated sentinel.
    const cold = prepareMobileDeviceKeyAuthSession({
      hostId,
      allowDeviceKey: true,
      deviceToken: migratedDeviceTokenFor('fork-1')
    })
    expect(cold.credentialNotReady).toBe(true)
    expect(cold.authCredential).toBeUndefined()

    const pair = generateMobileDeviceKeyPair()
    await activateHostDeviceKey(hostId, pair, 'fork-1')

    const active = prepareMobileDeviceKeyAuthSession({
      hostId,
      allowDeviceKey: true,
      deviceToken: 'live-bearer-token'
    })
    expect(active.credentialNotReady).toBe(false)
    expect(active.authCredential?.kind).toBe('device-key')
    // Non-auth transport errors must never latch bearer fallback.
    expect(active.onAuthRejected(new Error('E2EE v2 outbound buffer overflow'))).toBe('reject')
    expect(
      prepareMobileDeviceKeyAuthSession({
        hostId,
        allowDeviceKey: true,
        deviceToken: 'live-bearer-token'
      }).authCredential?.kind
    ).toBe('device-key')
    expect(active.onAuthRejected(new MobileE2EEAuthenticationError('registry_unavailable'))).toBe(
      'retry'
    )
    expect(active.onAuthRejected(new MobileE2EEAuthenticationError('bad_auth'))).toBe(
      'fallback-to-token'
    )

    // Next dial (Direct or Relay) must fall back to the live bearer token until a new key is activated.
    const nextDial = prepareMobileDeviceKeyAuthSession({
      hostId,
      allowDeviceKey: true,
      deviceToken: 'live-bearer-token'
    })
    expect(nextDial.authCredential).toBeUndefined()
    expect(nextDial.deviceKeyId).toBeNull()

    await activateHostDeviceKey(hostId, pair, 'fork-2')
    const afterReActivate = prepareMobileDeviceKeyAuthSession({
      hostId,
      allowDeviceKey: true,
      deviceToken: 'live-bearer-token'
    })
    expect(afterReActivate.authCredential?.kind).toBe('device-key')
    expect(afterReActivate.deviceKeyId).toBe('fork-2')
  })
})
