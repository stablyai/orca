import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import { DesktopPushService } from './desktop-push-service'
import type { PushGatewayClient } from './push-gateway-client'
import { PushUnregisterOutbox } from './push-unregister-outbox'
import { DeviceRegistry } from '../rpc/server/pairing/device-registry'
import { loadOrCreateE2EEKeypair } from '../rpc/server/pairing/e2ee-keypair'

let dir: string

beforeEach(() => {
  vi.stubEnv('ORCA_MOBILE_PUSH_MODE', '')
  dir = mkdtempSync(join(tmpdir(), 'orca-push-mode-'))
})

afterEach(() => {
  vi.unstubAllEnvs()
  removeTreeSync(dir)
})

describe('DesktopPushService push mode', () => {
  it('does not register a phone when Off is chosen while an earlier delete is pending', async () => {
    const registry = new DeviceRegistry(dir)
    const phone = registry.addDevice('Phone', 'mobile')
    registry.updateLastSeen(phone.deviceId)
    const outbox = new PushUnregisterOutbox(dir)
    outbox.enqueue({ registrationId: 'old-reg', deviceId: phone.deviceId })
    let mode = 'full'
    const client = {
      registerDevice: vi.fn(async () => ({ ok: true as const, registrationId: 'new-reg' })),
      deleteDevice: vi.fn(async () => {
        // The user turns push Off while the gateway delete is in flight.
        mode = 'disabled'
        return true
      }),
      send: vi.fn(),
      currentClockSkewMs: vi.fn(async () => null)
    }
    const service = DesktopPushService.create({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only the push service dependencies exercised here.
      runtime: {
        requireStore: () => ({ getSettings: () => ({ notifications: { mobilePushMode: mode } }) })
      } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only keypair, registry and outbox accessors.
      runtimeRpc: {
        getE2EEKeypair: () => loadOrCreateE2EEKeypair(dir),
        getDeviceRegistry: () => registry,
        getPushUnregisterOutbox: () => outbox,
        setOnPushUnregisterQueued: vi.fn()
      } as never,
      gatewayUrl: 'https://push.example.invalid',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake gateway client for register/delete.
      client: client as unknown as PushGatewayClient,
      scheduleRetry: vi.fn()
    })!

    const result = await service.register({
      deviceId: phone.deviceId,
      platform: 'ios',
      token: 'ExponentPushToken[phone]',
      filter: { onlyWhenDesktopAway: false }
    })

    expect(client.deleteDevice).toHaveBeenCalledWith('old-reg')
    expect(client.registerDevice).not.toHaveBeenCalled()
    expect(result.registered).toBe(false)
    expect(registry.getDevice(phone.deviceId)?.pushRegistration).toBeUndefined()
  })

  it('does not send a test push when Off is chosen while the gateway session is pending', async () => {
    const registry = new DeviceRegistry(dir)
    const phone = registry.addDevice('Phone', 'mobile')
    registry.updateLastSeen(phone.deviceId)
    let mode = 'full'
    const sent: unknown[] = []
    const client = {
      registerDevice: vi.fn(async () => ({ ok: true as const, registrationId: 'reg' })),
      deleteDevice: vi.fn(async () => true),
      send: vi.fn(async (input: { notification: unknown; stillAllowed?: () => boolean }) => {
        // Stands in for the client's session wait before the request leaves.
        mode = 'disabled'
        if (input.stillAllowed && !input.stillAllowed()) {
          return { ok: false as const, reason: 'unreachable' as const }
        }
        sent.push(input.notification)
        return {
          ok: true as const,
          results: [{ registrationId: 'reg', status: 'queued' as const }]
        }
      }),
      currentClockSkewMs: vi.fn(async () => null)
    }
    const service = DesktopPushService.create({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only the push service dependencies exercised here.
      runtime: {
        requireStore: () => ({ getSettings: () => ({ notifications: { mobilePushMode: mode } }) })
      } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only keypair, registry and outbox accessors.
      runtimeRpc: {
        getE2EEKeypair: () => loadOrCreateE2EEKeypair(dir),
        getDeviceRegistry: () => registry,
        getPushUnregisterOutbox: () => new PushUnregisterOutbox(dir),
        setOnPushUnregisterQueued: vi.fn()
      } as never,
      gatewayUrl: 'https://push.example.invalid',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake gateway client.
      client: client as unknown as PushGatewayClient,
      scheduleRetry: vi.fn()
    })!
    await service.register({
      deviceId: phone.deviceId,
      platform: 'ios',
      token: 'ExponentPushToken[phone]',
      filter: { onlyWhenDesktopAway: false }
    })

    const result = await service.test(phone.deviceId)

    expect(sent).toEqual([])
    expect(result.accepted).toBe(false)
  })
})
