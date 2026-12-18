import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished, vi } from 'vitest'
import WebSocket from 'ws'
import {
  clearHostQuitPending,
  markHostQuitPending
} from '../../../startup/quit/host-shutdown-state'
import { OrcaRuntimeService } from '../../orca-runtime'
import type { WebSocketTransport } from '../transports/websocket/ws-transport'
import { DeviceRegistry } from './pairing/device-registry'
import * as identity from './pairing/e2ee-keypair'
import { readRuntimeMetadata } from './runtime-metadata'
import { OrcaRuntimeRpcServer } from './runtime-rpc'

async function start(Server = OrcaRuntimeRpcServer) {
  const userDataPath = await mkdtemp(join(tmpdir(), 'orca-rpc-'))
  const server = new Server({
    runtime: new OrcaRuntimeService(),
    userDataPath,
    enableWebSocket: true,
    wsPort: 0
  })
  onTestFinished(async () => {
    clearHostQuitPending()
    await server.stop()
    await rm(userDataPath, { recursive: true, force: true })
  })
  await server.start()
  return { server, userDataPath }
}

it.each(['as-bound', 'widen'] as const)(
  'rejects %s requests revalidating across restart',
  async (exposure) => {
    const { server, userDataPath } = await start()
    const lock = new DatabaseSync(join(userDataPath, 'orca-runtime.json.lock'))
    const reading = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const readKey = identity.matchesStoredE2EEKeypair
    const spy = vi
      .spyOn(identity, 'matchesStoredE2EEKeypair')
      .mockImplementationOnce(async (...args) => {
        reading.resolve()
        await release.promise
        return readKey(...args)
      })
    try {
      lock.exec('BEGIN IMMEDIATE')
      server.refreshMetadata()
      const pending = server.createMobilePairingOffer({
        exposure,
        connectionMode: 'local-only',
        address: '127.0.0.1'
      })
      await reading.promise
      lock.exec('ROLLBACK')
      await server.stop()
      await server.start()
      release.resolve()
      await expect(pending).resolves.toMatchObject({ available: false })
      expect(server.getBoundWebSocketHost()).toBe('127.0.0.1')
      expect(new DeviceRegistry(userDataPath).listDevices()).toEqual([])
    } finally {
      release.resolve()
      spy.mockRestore()
      lock.close()
    }
  }
)

it('keeps a newer loopback-only QR when an older LAN choice is still checking its key', async () => {
  const { server, userDataPath } = await start()
  const keyRead = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const read = identity.matchesStoredE2EEKeypair
  const spy = vi
    .spyOn(identity, 'matchesStoredE2EEKeypair')
    .mockImplementationOnce(async (...args) => {
      keyRead.resolve()
      await resume.promise
      return read(...args)
    })
  try {
    const pending = server.createMobilePairingOffer({
      address: '127.0.0.1',
      connectionMode: 'local-only'
    })
    await keyRead.promise
    const later = server.createMobilePairingOffer({
      exposure: 'as-bound',
      connectionMode: 'local-only',
      address: '127.0.0.1',
      reach: 'this-computer'
    })
    const offer = await later
    resume.resolve()
    await expect(pending).resolves.toMatchObject({ available: false })
    expect(server.getBoundWebSocketHost()).toBe('127.0.0.1')
    expect(
      offer.available && new DeviceRegistry(userDataPath).getDevice(offer.deviceId)?.pairingReach
    ).toBe('this-computer')
  } finally {
    resume.resolve()
    spy.mockRestore()
  }
})

it('restores the original loopback port and discovery on veto without another pairing request', async () => {
  class InterruptedServer extends OrcaRuntimeRpcServer {
    protected override async dropWebSocket(transport: WebSocketTransport) {
      await super.dropWebSocket(transport)
      markHostQuitPending()
    }
  }
  const { server, userDataPath } = await start(InterruptedServer)
  const endpoint = server.getWebSocketEndpoint()!
  const original = readRuntimeMetadata(userDataPath)
  await expect(server.ensureNetworkExposure()).rejects.toThrow('stopping')
  expect(server.getWebSocketEndpoint()).toBeNull()
  clearHostQuitPending()
  await server.checkRuntimeMetadataOwnership()
  expect(readRuntimeMetadata(userDataPath)).toEqual(original)
  expect(server.getWebSocketEndpoint()).toBe(endpoint)
  await new Promise<void>((resolve, reject) => {
    const socket = new WebSocket(endpoint)
    socket.once('error', reject)
    socket.once('open', () => {
      socket.close()
      resolve()
    })
  })
})
