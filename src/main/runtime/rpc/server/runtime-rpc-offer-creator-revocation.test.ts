import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { RemoteRuntimeSharedControlConnection } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { parsePairingCode } from '../../../../shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionFromOffer } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { OrcaRuntimeService } from '../../orca-runtime'
import { runWithActiveRpcCaller } from '../callers/active-call'
import { noteCallerOpenedTerminal } from './pairing/paired-terminal-creators'
import { DeviceRegistry } from './pairing/device-registry'
import { OrcaRuntimeRpcServer } from './runtime-rpc'
import { readRuntimeMetadata } from './runtime-metadata'
import { sendRequest } from './runtime-rpc-test-harness'

describe('revoking a paired client', () => {
  it('reports an unavailable pairing registry without implying access was removed', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-unavailable-pairings-'))
    const server = new OrcaRuntimeRpcServer({
      runtime: new OrcaRuntimeService(),
      userDataPath,
      enableWebSocket: false
    })
    await server.start()
    try {
      const metadata = readRuntimeMetadata(userDataPath)!
      for (const [method, params] of [
        ['pairing.listDevices', undefined],
        ['pairing.revokeDevice', { deviceId: 'saved-device' }]
      ]) {
        expect(
          await sendRequest(metadata.transports[0]!.endpoint, {
            id: 'request',
            authToken: metadata.authToken,
            method,
            params
          })
        ).toMatchObject({
          ok: false,
          error: { message: 'The server could not read its saved pairings.' }
        })
      }
    } finally {
      await server.stop()
      rmSync(userDataPath, { recursive: true, force: true })
    }
  })

  it('revokes a newly seen child and its new Relay binding before reporting success', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-cascade-'))
    const server = new OrcaRuntimeRpcServer({
      runtime: new OrcaRuntimeService(),
      userDataPath,
      enableWebSocket: true,
      wsPort: 0
    })
    await server.start()
    try {
      const registry = server.getDeviceRegistry()!
      const parent = registry.addDevice('Desktop', 'runtime')
      const child = registry.addDevice('Phone', 'mobile', 'relay', [], {
        createdByDeviceId: parent.deviceId
      })
      const binding = {
        relayDeviceId: child.deviceId,
        relayHostId: 'host',
        ownerIdentityKey: 'first'
      }
      registry.setRelayBinding(child.deviceId, binding)
      const sibling = new DeviceRegistry(userDataPath)
      const outbox = server.getRelayRevokeOutbox()
      const enqueue = outbox.enqueue.bind(outbox)
      vi.spyOn(outbox, 'enqueue').mockImplementationOnce((old) => {
        const item = enqueue(old)
        sibling.updateLastSeen(child.deviceId)
        sibling.setRelayBinding(child.deviceId, { ...binding, ownerIdentityKey: 'second' })
        return item
      })

      expect(server.revokeRuntimeAccess(parent.deviceId)).toBe(true)
      const disk = new DeviceRegistry(userDataPath)
      expect(disk.validateToken(child.token)).toBeNull()
      expect(disk.listDevices()).toEqual([])
      expect(outbox.pendingFor('second', 'host')).toMatchObject([{ relayDeviceId: child.deviceId }])
    } finally {
      await server.stop()
      rmSync(userDataPath, { recursive: true, force: true })
    }
  })

  it('allows only the owner to list safe metadata and revoke a client and the links it minted', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-offer-creator-revoke-'))
    const server = new OrcaRuntimeRpcServer({
      runtime: new OrcaRuntimeService(),
      userDataPath,
      enableWebSocket: true,
      wsPort: 0
    })
    await server.start()
    const connections: RemoteRuntimeSharedControlConnection[] = []
    const offerCanFinish = Promise.withResolvers<void>()
    try {
      const offer = (args: { name: string; createdByDeviceId?: string }) => {
        const made = server.createPairingOffer({ address: '127.0.0.1', scope: 'runtime', ...args })
        if (!made.available) {
          throw new Error('WebSocket pairing unavailable')
        }
        const parsed = parsePairingCode(made.pairingUrl)!
        return { deviceId: made.deviceId, token: parsed.deviceToken, parsed }
      }
      const registry = server.getDeviceRegistry()!
      const teammate = offer({ name: 'Teammate' })
      const client = new RemoteRuntimeSharedControlConnection(
        pairedRuntimeConnectionFromOffer(teammate.parsed)
      )
      connections.push(client)
      expect(await client.request('pairing.listDevices', null, 5000)).toMatchObject({
        ok: false,
        error: { code: 'forbidden' }
      })
      const minted = offer({ name: 'Minted', createdByDeviceId: teammate.deviceId })
      registry.updateLastSeen(minted.deviceId)
      const unscanned = offer({ name: 'Unscanned', createdByDeviceId: teammate.deviceId })
      const descendantOffer = offer({ name: 'Grandchild', createdByDeviceId: minted.deviceId })
      const owners = offer({ name: 'Owner' })

      // The owner's request never reuses a link the teammate minted.
      expect(unscanned.deviceId).not.toBe(owners.deviceId)
      const metadata = readRuntimeMetadata(userDataPath)!
      const ownerRequest = (method: string, params?: unknown, authToken = metadata.authToken) =>
        sendRequest(metadata.transports[0]!.endpoint, { id: 'request', method, params, authToken })
      const target = { deviceId: teammate.deviceId }
      expect(await client.request('pairing.revokeDevice', target, 5000)).toMatchObject({
        ok: false,
        error: { code: 'forbidden' }
      })
      expect(await ownerRequest('pairing.listDevices', undefined, teammate.token)).toMatchObject({
        ok: false,
        error: { code: 'unauthorized' }
      })
      const list = await ownerRequest('pairing.listDevices')
      const { pairedAt, lastSeenAt } = registry.getDevice(teammate.deviceId)!
      expect(list).toMatchObject({ ok: true, result: { devices: expect.any(Array) } })
      expect(list.result).toEqual({
        devices: expect.arrayContaining([
          { ...target, name: 'Teammate', scope: 'runtime', pairedAt, lastSeenAt }
        ])
      })
      for (const device of [teammate, minted, unscanned, owners]) {
        expect(JSON.stringify(list)).not.toContain(device.token)
      }

      const offerStarted = Promise.withResolvers<void>()
      const exposure = vi.spyOn(server, 'ensureNetworkExposure').mockImplementation(async () => {
        offerStarted.resolve()
        await offerCanFinish.promise
      })
      const terminalHandle = 'pairing-revoke-test-terminal'
      runWithActiveRpcCaller({ kind: 'paired-device', deviceId: minted.deviceId }, () =>
        noteCallerOpenedTerminal(terminalHandle)
      )
      const lateOffer = ownerRequest('pairing.createOffer', {
        scope: 'runtime',
        address: '127.0.0.1',
        callerTerminalHandle: terminalHandle
      })
      await offerStarted.promise
      expect(await ownerRequest('pairing.revokeDevice', target)).toMatchObject({
        ok: true,
        result: { status: 'revoked' }
      })
      expect(await ownerRequest('pairing.revokeDevice', target)).toMatchObject({
        ok: true,
        result: { status: 'not_found' }
      })
      offerCanFinish.resolve()
      expect(await lateOffer).toMatchObject({
        ok: true,
        result: { available: false, reason: 'revoked' }
      })
      exposure.mockRestore()

      expect(registry.validateToken(teammate.token)).toBeNull()
      expect(registry.validateToken(minted.token)).toBeNull()
      expect(registry.validateToken(unscanned.token)).toBeNull()
      const reloaded = new DeviceRegistry(userDataPath)
      expect(reloaded.validateToken(descendantOffer.token)).toBeNull()
      expect(reloaded.listDevices().map((device) => device.deviceId)).toEqual([owners.deviceId])
      expect(reloaded.validateToken(owners.token)?.deviceId).toBe(owners.deviceId)
    } finally {
      offerCanFinish.resolve()
      for (const connection of connections) {
        connection.close()
      }
      await server.stop()
      rmSync(userDataPath, { recursive: true, force: true })
    }
  })
})
