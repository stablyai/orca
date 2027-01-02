import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { removeTreeSync } from '#shared/file-write/windows-transient-lock-removal'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { OrcaRuntimeRpcServer } from '../runtime-rpc'
import { readRuntimeMetadata } from '../runtime-metadata'
import { sendRequest } from '../runtime-rpc-test-harness'
import { DeviceRegistry } from './device-registry'
import { RUNTIME_PAIRING_OFFER_TTL_MS } from './pairing-offer-expiry'

it('keeps a local owner link on loopback across restart even with an unused network link', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-owner-pairing-'))
  const start = async () => {
    const server = new OrcaRuntimeRpcServer({
      runtime: new OrcaRuntimeService(),
      userDataPath,
      enableWebSocket: true,
      wsPort: 0
    })
    await server.start()
    return server
  }
  let server = await start()
  try {
    const registry = server.getDeviceRegistry()!
    const network = registry.getOrCreatePendingDevice('Other computer', 'runtime', 'network')
    const metadata = readRuntimeMetadata(userDataPath)!
    const localOffer = (address?: string) =>
      sendRequest(metadata.transports[0]!.endpoint, {
        id: 'local-offer',
        authToken: metadata.authToken,
        method: 'pairing.createOffer',
        params: { scope: 'runtime', reach: 'this-computer', address }
      })

    const reply = await localOffer()
    expect(reply.ok).toBe(true)
    expect(reply.result).toMatchObject({ available: true, endpoint: server.getWebSocketEndpoint() })
    expect(server.getBoundWebSocketHost()).toBe('127.0.0.1')
    const local = registry.listDevices().find((d) => d.pairingReach === 'this-computer')!
    expect(local.deviceId).not.toBe(network.deviceId)
    expect((await localOffer('localhost')).result).toMatchObject({ deviceId: local.deviceId })
    expect((await localOffer('192.0.2.1')).result).toMatchObject({ available: false })
    expect(server.getBoundWebSocketHost()).toBe('127.0.0.1')
    expect(registry.getDevice(network.deviceId)?.pairingReach).toBe('network')

    registry.updateLastSeen(local.deviceId)
    await server.stop()
    server = await start()
    expect(server.getBoundWebSocketHost()).toBe('127.0.0.1')
    const reopened = server.getDeviceRegistry()!
    expect(reopened.getDevice(local.deviceId)?.pairingReach).toBe('this-computer')
    reopened.getOrCreatePendingDevice('Local', 'runtime', 'this-computer')
    expect(reopened.getDevice(network.deviceId)?.pairingReach).toBe('network')
  } finally {
    await server.stop()
    removeTreeSync(userDataPath)
  }
})

it('reuses expiring Settings links only for the same reach', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-settings-pairing-'))
  try {
    const registry = new DeviceRegistry(dir)
    const offer = (reach: 'network' | 'this-computer') =>
      registry.getOrCreatePendingDevice('Desktop', 'runtime', reach, [], {
        offerTtlMs: RUNTIME_PAIRING_OFFER_TTL_MS
      })
    const network = offer('network')
    const local = offer('this-computer')
    expect(local.pairingReach).toBe('this-computer')
    expect(local.deviceId).not.toBe(network.deviceId)
    expect(offer('network').deviceId).toBe(network.deviceId)
    expect(offer('this-computer').deviceId).toBe(local.deviceId)
  } finally {
    removeTreeSync(dir)
  }
})
