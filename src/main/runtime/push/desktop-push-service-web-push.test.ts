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
  dir = mkdtempSync(join(tmpdir(), 'topo-web-push-'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  removeTreeSync(dir)
})

function createService(registry: DeviceRegistry) {
  const outbox = new PushUnregisterOutbox(dir)
  const keypair = loadOrCreateE2EEKeypair(dir)
  const registerDevice = vi.fn(async () => ({ ok: true as const, registrationId: 'reg-1' }))
  const client = {
    registerDevice,
    deleteDevice: vi.fn(async () => true),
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
  return { service: service!, registerDevice }
}

const webPushInput = (deviceId: string) => ({
  deviceId,
  platform: 'web' as const,
  token: JSON.stringify({
    endpoint: 'https://push.example.invalid/sub/abc',
    keys: { p256dh: 'p256dh-key', auth: 'auth-secret' }
  }),
  filter: { onlyWhenDesktopAway: false, sound: true }
})

describe('web push registration on a paired browser tab', () => {
  it('registers a browser tab runtime-scope row and surfaces it as a live push target', async () => {
    const registry = new DeviceRegistry(dir)
    const browser = registry.addDevice('Browser', 'runtime')
    registry.updateLastSeen(browser.deviceId)
    const { service, registerDevice } = createService(registry)

    const result = await service.register(webPushInput(browser.deviceId))

    expect(result).toEqual({ registered: true, registrationId: 'reg-1' })
    expect(registerDevice).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: browser.deviceId, platform: 'web' })
    )
    expect(livePushTargets(registry.listDevices(), NOW).map((t) => t.deviceId)).toEqual([
      browser.deviceId
    ])
  })

  it('refuses a web registration against a mobile-scope device row', async () => {
    const registry = new DeviceRegistry(dir)
    const phone = registry.addDevice('Phone', 'mobile')
    registry.updateLastSeen(phone.deviceId)
    const { service, registerDevice } = createService(registry)

    const result = await service.register(webPushInput(phone.deviceId))

    expect(result).toEqual({ registered: false, reason: 'not_mobile' })
    expect(registerDevice).not.toHaveBeenCalled()
  })
})
