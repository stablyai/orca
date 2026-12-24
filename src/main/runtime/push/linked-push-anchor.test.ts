import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import { DesktopPushService } from './desktop-push-service'
import { livePushTargets } from './push-dispatcher'
import type { PushGatewayClient } from './push-gateway-client'
import { PushUnregisterOutbox } from './push-unregister-outbox'
import { DeviceRegistry } from '../rpc/server/pairing/device-registry'
import { loadOrCreateE2EEKeypair } from '../rpc/server/pairing/e2ee-keypair'

const NOW = Date.UTC(2026, 0, 1)
let dir: string

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  dir = mkdtempSync(join(tmpdir(), 'orca-linked-push-anchor-'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  removeTreeSync(dir)
})

function createService(registry: DeviceRegistry) {
  const outbox = new PushUnregisterOutbox(dir)
  const keypair = loadOrCreateE2EEKeypair(dir)
  const deletedIds: string[] = []
  let seq = 0
  const client = {
    registerDevice: vi.fn(async () => ({ ok: true as const, registrationId: `reg-${++seq}` })),
    deleteDevice: vi.fn(async (registrationId: string) => {
      deletedIds.push(registrationId)
      return true
    }),
    send: vi.fn(),
    currentClockSkewMs: vi.fn(async () => null)
  }
  const service = DesktopPushService.create({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only the push service dependencies exercised here.
    runtime: {
      setMobilePushRegistrar: vi.fn(),
      onNotificationDispatched: vi.fn(() => () => {}),
      onClientEvent: vi.fn(() => () => {}),
      listSessions: vi.fn(() => []),
      getNotificationUnreadCount: vi.fn(() => 0)
    } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only keypair, registry and outbox accessors.
    runtimeRpc: {
      getE2EEKeypair: () => keypair,
      getDeviceRegistry: () => registry,
      getPushUnregisterOutbox: () => outbox,
      setOnPushUnregisterQueued: vi.fn()
    } as never,
    gatewayUrl: 'https://push.example.invalid',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake gateway client for register/delete.
    client: client as unknown as PushGatewayClient,
    scheduleRetry: vi.fn()
  })
  return { service: service!, deletedIds }
}

// SHA-256 of `ios\0<token>`, as the phone sends it.
const PHONE_1_DIGEST = 'Vk6ra9Fw7HrdhApDlhKONd8QpYveTxpLKbqFD1SijUs'
const PHONE_B_DIGEST = 'dIb01byNT3SKyuW7Q3rAqR1PK03jF_n2Hq-AdB06nsU'

const pushInput = (deviceId: string, token = 'ExponentPushToken[phone-1]') => ({
  deviceId,
  platform: 'ios' as const,
  token,
  filter: { onlyWhenDesktopAway: false, sound: true }
})

describe('linked push registration cleanup across device-key migration', () => {
  it('unregisters the bearer anchor when a migrated fork opts out before re-registering', async () => {
    const registry = new DeviceRegistry(dir)
    const legacy = registry.addDevice('Phone', 'mobile')
    registry.updateLastSeen(legacy.deviceId)
    const { service, deletedIds } = createService(registry)

    const registered = await service.register(pushInput(legacy.deviceId))
    expect(registered).toEqual({ registered: true, registrationId: 'reg-1' })

    const fork = registry.forkDeviceKey(
      legacy.deviceId,
      Buffer.from(nacl.sign.keyPair().publicKey).toString('base64'),
      'iPhone'
    )

    // Disabling push on the migrated fork cleans up the anchor registration and leaves no live targets.
    expect(await service.unregister(fork.deviceId, PHONE_1_DIGEST)).toEqual({ unregistered: true })
    await service.flushUnregisterOutbox()
    expect(deletedIds).toEqual(['reg-1'])
    expect(registry.getDevice(legacy.deviceId)?.pushRegistration).toBeUndefined()
    expect(livePushTargets(registry.listDevices(), NOW)).toEqual([])
  })

  it('retires the anchor registration when a migrated fork re-registers the same push token', async () => {
    const registry = new DeviceRegistry(dir)
    const legacy = registry.addDevice('Phone', 'mobile')
    registry.updateLastSeen(legacy.deviceId)
    const { service, deletedIds } = createService(registry)

    await service.register(pushInput(legacy.deviceId))
    const fork = registry.forkDeviceKey(
      legacy.deviceId,
      Buffer.from(nacl.sign.keyPair().publicKey).toString('base64'),
      'iPhone'
    )

    const reRegistered = await service.register(pushInput(fork.deviceId))
    expect(reRegistered).toEqual({ registered: true, registrationId: 'reg-2' })
    await service.flushUnregisterOutbox()
    expect(deletedIds).toEqual(['reg-1'])
    expect(registry.getDevice(legacy.deviceId)?.pushRegistration).toBeUndefined()
    expect(livePushTargets(registry.listDevices(), NOW).map((t) => t.deviceId)).toEqual([
      fork.deviceId
    ])

    expect(await service.unregister(fork.deviceId)).toEqual({ unregistered: true })
    await service.flushUnregisterOutbox()
    expect(deletedIds).toEqual(['reg-1', 'reg-2'])
    expect(livePushTargets(registry.listDevices(), NOW)).toEqual([])
  })

  it('preserves the anchor registration on ephemeral opt-out and repeated opt-out from a distinct-token fork', async () => {
    const registry = new DeviceRegistry(dir)
    const legacy = registry.addDevice('Phone', 'mobile')
    registry.updateLastSeen(legacy.deviceId)
    const { service, deletedIds } = createService(registry)

    await service.register(pushInput(legacy.deviceId, 'ExponentPushToken[phone-a]'))
    const ephemeral = registry.forkDeviceKey(
      legacy.deviceId,
      Buffer.from(nacl.sign.keyPair().publicKey).toString('base64'),
      'Browser',
      { ephemeral: true }
    )
    expect(await service.unregister(ephemeral.deviceId)).toEqual({ unregistered: false })
    expect(registry.getDevice(legacy.deviceId)?.pushRegistration?.registrationId).toBe('reg-1')

    const forkB = registry.forkDeviceKey(
      legacy.deviceId,
      Buffer.from(nacl.sign.keyPair().publicKey).toString('base64'),
      'iPhone B'
    )
    await service.register(pushInput(forkB.deviceId, 'ExponentPushToken[phone-b]'))
    expect(await service.unregister(forkB.deviceId)).toEqual({ unregistered: true })
    // Repeating opt-out on forkB must still preserve phone A's registration on the shared anchor.
    expect(await service.unregister(forkB.deviceId)).toEqual({ unregistered: false })
    await service.flushUnregisterOutbox()
    expect(deletedIds).toEqual(['reg-2'])
    expect(registry.getDevice(legacy.deviceId)?.pushRegistration?.registrationId).toBe('reg-1')
  })

  it.each([
    ['a phone that names itself', PHONE_B_DIGEST],
    ['an older phone that sends no digest', undefined]
  ])('keeps another phone on a shared pairing when %s migrates and opts out', async (_, digest) => {
    const registry = new DeviceRegistry(dir)
    const shared = registry.addDevice('Phone', 'mobile')
    registry.updateLastSeen(shared.deviceId)
    const { service, deletedIds } = createService(registry)
    await service.register(pushInput(shared.deviceId))
    const forkB = registry.forkDeviceKey(
      shared.deviceId,
      Buffer.from(nacl.sign.keyPair().publicKey).toString('base64'),
      'iPhone B'
    )

    expect(await service.unregister(forkB.deviceId, digest)).toEqual({ unregistered: false })
    await service.flushUnregisterOutbox()
    expect(deletedIds).toEqual([])
    expect(livePushTargets(registry.listDevices(), NOW).map((t) => t.deviceId)).toEqual([
      shared.deviceId
    ])
  })

  it('clears a shared row only for the phone it holds, and a keyed row even after its token rolled', async () => {
    const registry = new DeviceRegistry(dir)
    const shared = registry.addDevice('Phone', 'mobile')
    registry.updateLastSeen(shared.deviceId)
    const { service, deletedIds } = createService(registry)
    await service.register(pushInput(shared.deviceId))

    expect(await service.unregister(shared.deviceId, PHONE_B_DIGEST)).toEqual({
      unregistered: false
    })
    expect(await service.unregister(shared.deviceId, PHONE_1_DIGEST)).toEqual({
      unregistered: true
    })
    await service.flushUnregisterOutbox()
    expect(deletedIds).toEqual(['reg-1'])

    const fork = registry.forkDeviceKey(
      shared.deviceId,
      Buffer.from(nacl.sign.keyPair().publicKey).toString('base64'),
      'iPhone'
    )
    await service.register(pushInput(fork.deviceId, 'ExponentPushToken[before-roll]'))
    expect(await service.unregister(fork.deviceId, PHONE_1_DIGEST)).toEqual({ unregistered: true })
    expect(livePushTargets(registry.listDevices(), NOW)).toEqual([])
  })
})
