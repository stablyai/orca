import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { DesktopPairingNotification } from '../../../../shared/remote-runtime/pairing/desktop-pairing-notification'
import { RemoteRuntimeSharedControlConnection } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { parsePairingCode } from '../../../../shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionFromOffer } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { OrcaRuntimeService } from '../../orca-runtime'
import { OrcaRuntimeRpcServer } from './runtime-rpc'
import { readRuntimeMetadata } from './runtime-metadata'
import { sendRequest } from './runtime-rpc-test-harness'

function assertAvailableOffer(value: unknown): {
  available: true
  deviceId: string
  pairingUrl: string
  scope: 'runtime'
} {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('available' in value) ||
    value.available !== true ||
    !('deviceId' in value) ||
    typeof value.deviceId !== 'string' ||
    !('pairingUrl' in value) ||
    typeof value.pairingUrl !== 'string' ||
    !('scope' in value) ||
    value.scope !== 'runtime'
  ) {
    throw new Error('Expected an available runtime pairing offer')
  }
  return {
    available: true,
    deviceId: value.deviceId,
    pairingUrl: value.pairingUrl,
    scope: value.scope
  }
}

describe('desktop pairing notifications', () => {
  it('emits cli-offer-created for owner RPC offers and device-paired once on first sighting', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-desktop-pairing-notice-'))
    const server = new OrcaRuntimeRpcServer({
      runtime: new OrcaRuntimeService(),
      userDataPath,
      enableWebSocket: true,
      wsPort: 0
    })
    const notifications: DesktopPairingNotification[] = []
    server.setOnDesktopPairingNotification((notification) => {
      notifications.push(notification)
    })
    await server.start()
    const connections: RemoteRuntimeSharedControlConnection[] = []
    try {
      // Desktop Settings offers should not emit cli-offer-created.
      const desktopOffer = server.createPairingOffer({
        address: '127.0.0.1',
        scope: 'runtime',
        name: 'Desktop Offer'
      })
      expect(desktopOffer.available).toBe(true)
      expect(notifications).toEqual([])

      // Owner CLI offers (`orca pair`) emit cli-offer-created.
      const metadata = readRuntimeMetadata(userDataPath)!
      const rpcResponse = await sendRequest(metadata.transports[0]!.endpoint, {
        id: 'create-offer',
        authToken: metadata.authToken,
        method: 'pairing.createOffer',
        params: { scope: 'runtime', address: '127.0.0.1', rotate: true }
      })
      expect(rpcResponse.ok).toBe(true)
      const offer = assertAvailableOffer(rpcResponse.result)
      expect(offer.available).toBe(true)
      expect(notifications).toEqual([
        expect.objectContaining({
          kind: 'cli-offer-created',
          deviceId: offer.deviceId,
          scope: 'runtime'
        })
      ])

      // First authenticated connection emits device-paired with the real source class.
      const parsed = parsePairingCode(offer.pairingUrl)!
      const firstClient = new RemoteRuntimeSharedControlConnection(
        pairedRuntimeConnectionFromOffer(parsed)
      )
      connections.push(firstClient)
      const firstReply = await firstClient.request('pairing.listDevices', null, 5000)
      expect(firstReply).toMatchObject({ ok: false, error: { code: 'forbidden' } })
      expect(notifications).toHaveLength(2)
      expect(notifications[1]).toEqual(
        expect.objectContaining({
          kind: 'device-paired',
          deviceId: offer.deviceId,
          scope: 'runtime',
          source: 'loopback'
        })
      )

      // Subsequent connections for the same device must not re-emit device-paired.
      firstClient.close()
      const secondClient = new RemoteRuntimeSharedControlConnection(
        pairedRuntimeConnectionFromOffer(parsed)
      )
      connections.push(secondClient)
      const secondReply = await secondClient.request('pairing.listDevices', null, 5000)
      expect(secondReply).toMatchObject({ ok: false, error: { code: 'forbidden' } })
      expect(notifications).toHaveLength(2)
      secondClient.close()

      // One-click revoke removes access immediately.
      expect(server.revokeRuntimeAccess(offer.deviceId)).toBe(true)

      // Delegated phone rows must not emit primary device-paired notices.
      const registry = server.getDeviceRegistry()!
      const parent = registry.addDevice('Parent Desktop', 'runtime')
      registry.updateLastSeen(parent.deviceId)
      const [delegated] = registry.upsertDelegatedMobileDevices(parent, [
        { phoneKey: 'phone-1', name: 'Relayed Phone' }
      ])
      expect(registry.updateLastSeenDeferred(delegated!.deviceId)).toBeNull()

      // If first-sighting persistence throws, the next successful sighting still reports pairing.
      const flaky = registry.addDevice('Flaky Disk Phone', 'mobile')
      const originalSave = registry['save'].bind(registry)
      registry['save'] = () => {
        throw new Error('disk full')
      }
      expect(() => registry.updateLastSeenDeferred(flaky.deviceId)).toThrow('disk full')
      registry['save'] = originalSave
      expect(registry.updateLastSeenDeferred(flaky.deviceId)?.deviceId).toBe(flaky.deviceId)
      expect(registry.updateLastSeenDeferred(flaky.deviceId)).toBeNull()
    } finally {
      for (const connection of connections) {
        connection.close()
      }
      await server.stop()
      rmSync(userDataPath, { recursive: true, force: true })
    }
  })
})
