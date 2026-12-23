import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
  dir = mkdtempSync(join(tmpdir(), 'orca-desktop-push-order-'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  removeTreeSync(dir)
})

describe('DesktopPushService per-device operation ordering', () => {
  it('runs unregister after an in-flight register for the same device and deletes the registration', async () => {
    const registry = new DeviceRegistry(dir)
    const phone = registry.addDevice('Phone', 'mobile')
    registry.updateLastSeen(phone.deviceId)

    const outbox = new PushUnregisterOutbox(dir)
    const keypair = loadOrCreateE2EEKeypair(dir)
    const deletedIds: string[] = []
    let resolveRegister!: (value: { ok: true; registrationId: string }) => void
    const registerInFlight = new Promise<{ ok: true; registrationId: string }>((resolve) => {
      resolveRegister = resolve
    })

    const client = {
      registerDevice: vi.fn(() => registerInFlight),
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

    const registerPromise = service!.register({
      deviceId: phone.deviceId,
      platform: 'ios',
      token: 'apns-token-1',
      filter: { onlyWhenDesktopAway: false, sound: true }
    })

    // Unregister arrives immediately while registerDevice is still waiting on the gateway.
    let unregisterSettled = false
    const unregisterPromise = service!.unregister(phone.deviceId).then((result) => {
      unregisterSettled = true
      return result
    })

    await Promise.resolve()
    await Promise.resolve()
    expect(unregisterSettled).toBe(false)

    resolveRegister({ ok: true, registrationId: 'reg-1' })

    expect(await registerPromise).toEqual({ registered: true, registrationId: 'reg-1' })
    expect(await unregisterPromise).toEqual({ unregistered: true })
    await service!.flushUnregisterOutbox()

    expect(deletedIds).toEqual(['reg-1'])
    expect(registry.getDevice(phone.deviceId)?.pushRegistration).toBeUndefined()
    expect(livePushTargets(registry.listDevices(), NOW)).toEqual([])
  })
})
