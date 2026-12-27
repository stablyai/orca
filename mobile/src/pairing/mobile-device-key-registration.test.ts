import { describe, expect, it, vi } from 'vitest'
import { verifyDeviceProof } from '../../../src/shared/remote-runtime/pairing/device-key-proof'
import { RegisterDeviceKeyParamsSchema } from '../../../src/shared/remote-runtime/pairing/device-key-registration-contract'
import {
  DEVICE_KEY_RUNTIME_CAPABILITY,
  REGISTER_DEVICE_KEY_METHOD
} from '../../../src/shared/remote-runtime/pairing/device-key-capability'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import { watchHostDeviceKeyMigration } from './mobile-host-device-key-migration'
import * as hostActions from '../host-catalog/host-action'
import { writeStoredHostProfiles } from '../host-catalog/host-metadata-store'
import { hostListMutationsSettled } from '../host-catalog/host-list-mutation-queue'
import {
  readHostDeviceToken,
  writeHostDeviceToken
} from '../host-credentials/host-device-token-store'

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

vi.mock('@react-native-async-storage/async-storage', () => {
  const values = new Map<string, string>()
  return {
    default: {
      getItem: async (key: string) => values.get(key) ?? null,
      setItem: async (key: string, value: string) => void values.set(key, value),
      removeItem: async (key: string) => void values.delete(key)
    }
  }
})

vi.mock('expo-secure-store', () => {
  const values = new Map<string, string>()
  return {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
    getItemAsync: async (key: string) => values.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => void values.set(key, value),
    deleteItemAsync: async (key: string) => void values.delete(key)
  }
})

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

  it('keeps late observer authentication callbacks from changing a re-paired host', async () => {
    const hostId = 'observer-auth'
    const begin = () =>
      prepareMobileDeviceKeyAuthSession({ hostId, deviceToken: 'bearer', allowDeviceKey: true })
    const observer = vi.spyOn(hostActions, 'isHostCatalogObserver').mockReturnValue(true)
    try {
      await activateHostDeviceKey(hostId, generateMobileDeviceKeyPair(), 'original')
      const accepted = begin()
      const refused = begin()
      expect(accepted.deviceKeyId).toBe('original')
      await writeStoredHostProfiles([
        {
          id: hostId,
          name: 'Desk',
          endpoint: 'ws://desk:6768',
          publicKeyB64: 'pk',
          lastConnected: 1
        }
      ])
      await writeHostDeviceToken(hostId, 'new-bearer')
      await activateHostDeviceKey(hostId, generateMobileDeviceKeyPair(), 'replacement')
      accepted.onAuthenticated()
      expect(
        refused.onAuthRejected(new MobileE2EEAuthenticationError('device_revoked', 'original'))
      ).toBe('reject')
      await hostListMutationsSettled()
      expect(await readHostDeviceToken(hostId)).toBe('new-bearer')
      expect((await readActiveHostDeviceKey(hostId))?.deviceId).toBe('replacement')
      // The primary process still owns normal post-authentication cleanup.
      observer.mockReturnValue(false)
      begin().onAuthenticated()
      await hostListMutationsSettled()
      expect(await readHostDeviceToken(hostId)).toBe('migrated:replacement')
    } finally {
      observer.mockRestore()
      await writeStoredHostProfiles([])
      evictHostDeviceKeyCache(hostId)
    }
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
