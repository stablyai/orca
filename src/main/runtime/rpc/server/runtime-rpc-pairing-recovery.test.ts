import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import WebSocket from 'ws'
import {
  clearHostQuitPending,
  markHostQuitPending
} from '../../../startup/quit/host-shutdown-state'
import { OrcaRuntimeService } from '../../orca-runtime'
import { DeviceRegistry } from './pairing/device-registry'
import { writeNewE2EEKeypair } from './pairing/e2ee-keypair'
import { requestRuntimePairingOffer } from './pairing/pairing-offer-requests'
import {
  clearRuntimeMetadataIfOwned,
  readRuntimeMetadata,
  writeRuntimeMetadata
} from './runtime-metadata'
import { OrcaRuntimeRpcServer } from './runtime-rpc'
import { DesktopRuntimeRpcServer } from './runtime-rpc-desktop'
import { sendRequest } from './runtime-rpc-test-harness'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  try {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup()
    }
  } finally {
    clearHostQuitPending()
  }
})

async function profile() {
  const userDataPath = await mkdtemp(join(tmpdir(), 'orca-rpc-'))
  cleanups.push(() => rm(userDataPath, { recursive: true, force: true }))
  const runtime = new OrcaRuntimeService()
  const options = { runtime, userDataPath, enableWebSocket: true, wsPort: 0 }
  function desktop(overrides: Partial<typeof options> & { pinnedBindHost?: string } = {}) {
    const server = new DesktopRuntimeRpcServer({ ...options, ...overrides }, null, () => {})
    cleanups.push(() => server.stop())
    return server
  }
  const read = () => readRuntimeMetadata(userDataPath)!
  const lock = () => {
    const handle = new DatabaseSync(join(userDataPath, 'orca-runtime.json.lock'))
    handle.exec('BEGIN IMMEDIATE')
    return handle
  }
  return { options, desktop, read, lock, keyFile: join(userDataPath, 'orca-e2ee-keypair.json') }
}

async function occupiedPort() {
  const owner = createServer((socket) => socket.end())
  await new Promise<void>((resolve, reject) => {
    owner.once('error', reject)
    owner.listen(0, '127.0.0.1', resolve)
  })
  cleanups.push(() => {
    owner.close()
  })
  const address = owner.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected a TCP listener')
  }
  return { owner, wsPort: address.port }
}

it('discards a late listener if its key changed during the occupied port probe', async () => {
  const { desktop, options, keyFile, read } = await profile()
  const { owner, wsPort } = await occupiedPort()
  const server = desktop({ wsPort })
  await server.start()
  const original = await readFile(keyFile)
  const local = read()
  owner.once('connection', () => writeNewE2EEKeypair(options.userDataPath))
  const offer = () =>
    sendRequest(local.transports[0]!.endpoint, {
      id: 'offer',
      method: 'pairing.createOffer',
      authToken: local.authToken,
      params: { scope: 'runtime', address: '127.0.0.1' }
    })
  expect(await offer()).toMatchObject({
    ok: true,
    result: { available: false, reason: 'e2ee_key_unavailable' }
  })
  expect(server.current).toBeUndefined()
  expect(read()).toEqual(local)
  expect(new DeviceRegistry(options.userDataPath).listDevices()).toEqual([])
  await writeFile(keyFile, original)
  expect(await offer()).toMatchObject({ ok: true, result: { available: true } })
})

it.each(['stop', 'veto'])(
  'keeps sibling discovery until a pending quit resolves by %s',
  async (resolution) => {
    const { desktop, options, read } = await profile()
    const { owner, wsPort } = await occupiedPort()
    const sibling = desktop({ runtime: new OrcaRuntimeService() })
    await sibling.start()
    const original = read()
    new DeviceRegistry(options.userDataPath).addDevice('Laptop', 'runtime')
    const server = desktop({ wsPort })
    const ready = Promise.withResolvers<void>()
    server.whenPairingReady(() => ready.resolve())
    owner.once('connection', markHostQuitPending)
    await server.start()
    expect(read()).toEqual(original)
    if (resolution === 'veto') {
      clearHostQuitPending()
      await ready.promise
      expect(read().runtimeId).toBe(options.runtime.getRuntimeId())
      expect(read().transports).toHaveLength(2)
    } else {
      await server.stop()
      await clearRuntimeMetadataIfOwned(
        options.userDataPath,
        process.pid,
        options.runtime.getRuntimeId()
      )
      expect(read()).toEqual(original)
      expect(
        await sendRequest(original.transports[0]!.endpoint, {
          id: 'probe',
          method: 'status.get',
          authToken: original.authToken
        })
      ).toMatchObject({ ok: true, _meta: { runtimeId: original.runtimeId } })
    }
  }
)

it('checks a warmed pairing session again at network exposure and grant creation', async () => {
  const { desktop, options } = await profile()
  const server = desktop()
  await server.start()
  const warmed = await server.pairing()
  const address = '127.0.0.1'
  const pending = requestRuntimePairingOffer(warmed, { address, reach: 'network' })
  markHostQuitPending()
  expect((await pending).available).toBe(false)
  expect(warmed.getBoundWebSocketHost()).toBe('127.0.0.1')
  expect(warmed.createPairingOffer({ address }).available).toBe(false)
  expect(new DeviceRegistry(options.userDataPath).listDevices()).toEqual([])
  clearHostQuitPending()
  expect(warmed.createPairingOffer({ address }).available).toBe(true)
})

it.each(['pairing', 'watch'])(
  'repairs the latest live endpoint via %s after contention',
  async (via) => {
    const { desktop, read, lock } = await profile()
    const server = desktop()
    await server.start()
    const local = read()
    const held = lock()
    try {
      const offer = await sendRequest(local.transports[0]!.endpoint, {
        id: 'offer',
        method: 'pairing.createOffer',
        authToken: local.authToken,
        params: { scope: 'runtime', address: '127.0.0.1' }
      })
      expect(offer).toMatchObject({ ok: true, result: { available: true } })
      expect(read()).toEqual(local)
    } finally {
      held.close()
    }
    await (via === 'pairing' ? server.pairing() : server.current!.checkRuntimeMetadataOwnership())
    expect(read()).toEqual({
      ...local,
      transports: [
        ...local.transports,
        { kind: 'websocket', endpoint: server.current!.getWebSocketEndpoint() }
      ]
    })
    expect(server.current!.getBoundWebSocketHost()).toBe('0.0.0.0')
  }
)

it('rechecks ownership after yielding a contended cleanup to a replacement runtime', async () => {
  const { desktop, options, read, lock } = await profile()
  const server = desktop()
  await server.start()
  const original = read()
  await server.stop()
  const held = lock()
  const cleanup = clearRuntimeMetadataIfOwned(
    options.userDataPath,
    original.pid,
    original.runtimeId
  )
  held.close()
  const replacement = { ...original, runtimeId: 'replacement' }
  writeRuntimeMetadata(options.userDataPath, replacement)
  await cleanup
  expect(read()).toEqual(replacement)
})

it('keeps both advertised transports alive when a readiness observer throws', async () => {
  const { desktop, read } = await profile()
  const server = desktop({ pinnedBindHost: '127.0.0.1' })
  server.whenPairingReady(() => {
    throw new Error('observer failed')
  })
  const ready = Promise.withResolvers<OrcaRuntimeRpcServer>()
  server.whenPairingReady(ready.resolve)
  await server.start()
  const original = read()
  await server.start()
  expect(server.current).toBe(await ready.promise)
  expect(read()).toEqual(original)
  expect(
    await sendRequest(original.transports[0]!.endpoint, {
      id: 'status',
      method: 'status.get',
      authToken: original.authToken
    })
  ).toMatchObject({ ok: true })
  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(original.transports[1]!.endpoint)
    ws.once('error', reject)
    ws.once('open', () => {
      ws.close()
      resolve()
    })
  })
})

it('restarts eager serve only when the original key is restored', async () => {
  const { options, read, keyFile } = await profile()
  const server = new OrcaRuntimeRpcServer({
    ...options,
    pinnedBindHost: '127.0.0.1',
    serveNetworkSources: { allowPublic: false, pairingAddress: null }
  })
  cleanups.push(() => server.stop())
  await server.start()
  const original = await readFile(keyFile)
  const accepted = server.getE2EEPublicKey()
  await server.stop()
  expect(server.getBoundWebSocketHost()).toBeNull()
  await rm(keyFile)
  await expect(server.start()).rejects.toThrow(/E2EE/)
  expect(server.getWebSocketEndpoint()).toBeNull()
  writeNewE2EEKeypair(options.userDataPath)
  await expect(server.start()).rejects.toThrow(/E2EE/)
  await writeFile(keyFile, original)
  await server.start()
  expect(server.getE2EEPublicKey()).toBe(accepted)
  expect(read().transports).toHaveLength(2)
  expect(server.createPairingOffer({ address: '127.0.0.1' }).available).toBe(true)
})

it('keeps loopback through a failed identity check and widens after the key returns', async () => {
  const { desktop, read, keyFile } = await profile()
  const server = desktop()
  await server.start()
  const paired = await server.pairing()
  const original = read()
  const key = await readFile(keyFile)
  const offer = async () =>
    requestRuntimePairingOffer(await server.pairing(), { address: '127.0.0.1', reach: 'network' })
  await rm(keyFile)
  expect((await offer()).available).toBe(false)
  expect(paired.getBoundWebSocketHost()).toBe('127.0.0.1')
  expect(read()).toEqual(original)
  await writeFile(keyFile, key)
  expect((await offer()).available).toBe(true)
  expect(paired.getBoundWebSocketHost()).toBe('0.0.0.0')
  expect(read().authToken).toBe(original.authToken)
})

it('retries a failed initial key read on the next eager start', async () => {
  const { options, keyFile, read } = await profile()
  const server = new OrcaRuntimeRpcServer(options)
  cleanups.push(() => server.stop())
  const original = writeNewE2EEKeypair(options.userDataPath)
  const key = await readFile(keyFile)
  await rm(keyFile)
  await mkdir(keyFile)
  await server.start()
  expect(read().transports).toHaveLength(1)
  await server.stop()
  await rm(keyFile, { recursive: true })
  await writeFile(keyFile, key)
  await server.start()
  expect(server.getE2EEPublicKey()).toBe(original.publicKeyB64)
  expect(read().transports).toHaveLength(2)
  expect(server.createPairingOffer({ address: '127.0.0.1' }).available).toBe(true)
})
