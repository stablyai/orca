import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { parsePairingCode } from '../../../../shared/remote-runtime/pairing/pairing'
import {
  clearHostQuitPending,
  markHostQuitPending
} from '../../../startup/quit/host-shutdown-state'
import { DeviceRegistry } from './pairing/device-registry'
import { writeNewE2EEKeypair } from './pairing/e2ee-keypair'
import { OrcaRuntimeService } from '../../orca-runtime'
import { readRuntimeMetadata } from './runtime-metadata'
import { DesktopRuntimeRpcServer } from './runtime-rpc-desktop'
import { sendRequest } from './runtime-rpc-test-harness'

function desktop(userDataPath: string, runtime = new OrcaRuntimeService()) {
  return new DesktopRuntimeRpcServer(
    { runtime, userDataPath, enableWebSocket: true, wsPort: 0 },
    null,
    () => {}
  )
}

it('adds one listener to the authenticated local session and restores a saved grant on restart', async () => {
  const path = await mkdtemp(join(tmpdir(), 'orca-rpc-'))
  let server = desktop(path)
  try {
    await server.start()
    const { authToken, transports } = readRuntimeMetadata(path)!
    expect(transports).toHaveLength(1)
    const endpoint = transports[0]!.endpoint
    const request = { id: 'list', method: 'pairing.listDevices', params: null }
    expect(await sendRequest(endpoint, { ...request, authToken: 'wrong' })).toMatchObject({
      ok: false,
      error: { code: 'unauthorized' }
    })
    expect(server.current).toBeUndefined()

    const results = await Promise.all([
      sendRequest(endpoint, { ...request, authToken }),
      sendRequest(endpoint, {
        id: 'offer',
        method: 'pairing.createOffer',
        authToken,
        params: { scope: 'runtime', address: '127.0.0.1' }
      })
    ])
    expect(results).toMatchObject([{ ok: true }, { ok: true, result: { available: true } }])
    expect(readRuntimeMetadata(path)).toMatchObject({
      authToken,
      transports: [transports[0], { kind: 'websocket' }]
    })

    await server.stop()
    server = desktop(path)
    await server.start()
    expect(server.current?.getBoundWebSocketHost()).toBe('127.0.0.1')
    expect(server.current?.getDeviceRegistry()?.listDevices()).toHaveLength(1)
  } finally {
    await server.stop()
    await rm(path, { recursive: true, force: true })
  }
})

it('fences a queued pairing request when a local-only session stops', async () => {
  const path = await mkdtemp(join(tmpdir(), 'orca-rpc-'))
  const server = desktop(path)
  try {
    await server.start()
    const pending = server.pairing()
    await Promise.all([server.stop(), expect(pending).rejects.toThrow('stopping')])
    expect(server.current).toBeUndefined()
    expect(readRuntimeMetadata(path)?.transports).toHaveLength(1)
  } finally {
    await rm(path, { recursive: true, force: true })
  }
})

it('keeps local CLI serving and retries saved devices after a failed startup import', async () => {
  const path = await mkdtemp(join(tmpdir(), 'orca-rpc-'))
  const server = desktop(path)
  try {
    new DeviceRegistry(path).addDevice('CLI', 'runtime')
    vi.doMock('./runtime-rpc', () => {
      throw new Error('Pairing chunk unavailable')
    })
    await server.start()
    expect(server.current).toBeUndefined()
    expect(await server.hasPairing()).toBe(true)
    const { authToken, transports } = readRuntimeMetadata(path)!
    const endpoint = transports[0]!.endpoint
    const status = await sendRequest(endpoint, { id: 'status', method: 'status.get', authToken })
    expect(status.ok).toBe(true)

    vi.doUnmock('./runtime-rpc')
    const devices = await sendRequest(endpoint, {
      id: 'list',
      method: 'pairing.listDevices',
      authToken
    })
    expect(devices).toMatchObject({ ok: true, result: { devices: [{ name: 'CLI' }] } })
    expect(readRuntimeMetadata(path)).toMatchObject({
      authToken,
      transports: [transports[0], { kind: 'websocket' }]
    })
  } finally {
    vi.doUnmock('./runtime-rpc')
    await server.stop()
    await rm(path, { recursive: true, force: true })
  }
})

it('defers first pairing and both readiness callbacks until a pending quit is vetoed', async () => {
  const path = await mkdtemp(join(tmpdir(), 'orca-rpc-'))
  const server = desktop(path)
  const ready = Promise.withResolvers<void>()
  const services: string[] = []
  try {
    await server.start()
    const { authToken, transports } = readRuntimeMetadata(path)!
    server.whenPairingReady(() => services.push('relay'))
    markHostQuitPending()
    const reply = await sendRequest(transports[0]!.endpoint, {
      id: 'list',
      method: 'pairing.listDevices',
      authToken
    })
    expect(reply.ok).toBe(false)
    expect(server.current).toBeUndefined()
    expect(services).toEqual([])
    server.whenPairingReady(() => {
      services.push('push')
      ready.resolve()
    })
    clearHostQuitPending()
    await ready.promise
    expect(server.current?.getBoundWebSocketHost()).toBe('127.0.0.1')
    expect(services).toEqual(['relay', 'push'])
  } finally {
    clearHostQuitPending()
    await server.stop()
    await rm(path, { recursive: true, force: true })
  }
})

it('leaves a live sibling in control of discovery during late binding and widening', async () => {
  const path = await mkdtemp(join(tmpdir(), 'orca-rpc-'))
  const first = desktop(path)
  const sibling = desktop(path)
  try {
    await first.start()
    await sibling.start()
    const owner = readRuntimeMetadata(path)!
    const attached = await first.pairing()
    expect(attached.getBoundWebSocketHost()).toBe('127.0.0.1')
    expect(readRuntimeMetadata(path)).toEqual(owner)
    await attached.ensureNetworkExposure()
    expect(attached.getBoundWebSocketHost()).toBe('0.0.0.0')
    expect(readRuntimeMetadata(path)).toEqual(owner)
  } finally {
    await Promise.all([first.stop(), sibling.stop()])
    await rm(path, { recursive: true, force: true })
  }
})

it.each(['missing', 'replaced', 'wrong secret', 'wrong public key'])(
  'refuses a %s keypair without rewriting it or changing the session fingerprint',
  async (change) => {
    const path = await mkdtemp(join(tmpdir(), 'orca-rpc-'))
    const runtime = new OrcaRuntimeService()
    const server = desktop(path, runtime)
    const file = join(path, 'orca-e2ee-keypair.json')
    try {
      await server.start()
      const publicKey = runtime.botShareDevices!.getE2EEPublicKey()
      expect(publicKey).toBeTruthy()
      const original = await readFile(file, 'utf8')
      const ready: string[] = []
      server.whenPairingReady((active) => ready.push(active.getE2EEPublicKey()!))
      if (change === 'missing') {
        await rm(file)
      } else if (change === 'replaced') {
        writeNewE2EEKeypair(path)
      } else {
        const saved = JSON.parse(original)
        saved[change === 'wrong secret' ? 'secretKeyB64' : 'publicKeyB64'] =
          Buffer.alloc(32).toString('base64')
        await writeFile(file, JSON.stringify(saved))
      }
      const before = await readFile(file, 'utf8').catch(() => null)
      const { authToken, transports } = readRuntimeMetadata(path)!
      const offer = () =>
        sendRequest(transports[0]!.endpoint, {
          id: 'offer',
          method: 'pairing.createOffer',
          authToken,
          params: { scope: 'runtime', address: '127.0.0.1' }
        })
      expect(await offer()).toMatchObject({
        ok: true,
        result: { available: false, reason: 'e2ee_key_unavailable' }
      })
      expect(server.current).toBeUndefined()
      expect(ready).toEqual([])
      expect(readRuntimeMetadata(path)?.transports).toHaveLength(1)
      expect(runtime.botShareDevices!.getE2EEPublicKey()).toBe(publicKey)
      expect(await readFile(file, 'utf8').catch(() => null)).toBe(before)

      await writeFile(file, original)
      expect(await offer()).toMatchObject({ ok: true, result: { available: true } })
      expect(ready).toEqual([publicKey])
      expect(server.current?.getWebSocketEndpoint()).toBeTruthy()
    } finally {
      await server.stop()
      await rm(path, { recursive: true, force: true })
    }
  }
)

it('advertises the derived key when the original file has a stale public key', async () => {
  const path = await mkdtemp(join(tmpdir(), 'orca-rpc-'))
  const server = desktop(path)
  try {
    const { publicKeyB64 } = writeNewE2EEKeypair(path)
    const file = join(path, 'orca-e2ee-keypair.json')
    const saved = JSON.parse(await readFile(file, 'utf8'))
    saved.publicKeyB64 = Buffer.alloc(32).toString('base64')
    await writeFile(file, JSON.stringify(saved))
    await server.start()
    expect(server.current).toBeUndefined()
    const offer = (await server.pairing()).createPairingOffer({ address: '127.0.0.1' })
    expect(offer.available && parsePairingCode(offer.pairingUrl)?.publicKeyB64).toBe(publicKeyB64)
    expect(await readFile(file, 'utf8')).toBe(JSON.stringify(saved))
  } finally {
    await server.stop()
    await rm(path, { recursive: true, force: true })
  }
})

it('rejects an occupied explicit port and can retry startup after it is released', async () => {
  const path = await mkdtemp(join(tmpdir(), 'orca-rpc-'))
  const owner = desktop(path)
  try {
    await owner.start()
    const endpoint = (await owner.pairing()).getWebSocketEndpoint()!
    const server = new DesktopRuntimeRpcServer(
      {
        runtime: new OrcaRuntimeService(),
        userDataPath: path,
        enableWebSocket: true,
        requirePinnedWsPort: true,
        wsPort: Number(new URL(endpoint).port)
      },
      null,
      () => {}
    )
    try {
      await expect(server.start()).rejects.toMatchObject({ code: 'pinned_port_unavailable' })
      expect(server.current).toBeUndefined()
      await owner.stop()
      await server.start()
      expect(server.current?.getWebSocketEndpoint()).toBe(endpoint)
    } finally {
      await server.stop()
    }
  } finally {
    await owner.stop()
    await rm(path, { recursive: true, force: true })
  }
})

it.each([true, false])(
  'cancels discovery during host descriptor publication with saved device = %s',
  async (saved) => {
    const path = await mkdtemp(join(tmpdir(), 'orca-rpc-'))
    const runtime = new OrcaRuntimeService()
    let attempt: DesktopRuntimeRpcServer['current']
    const server = new DesktopRuntimeRpcServer(
      { runtime, userDataPath: path, enableWebSocket: true, wsPort: 0 },
      null,
      (candidate) => {
        attempt = candidate
      }
    )
    let stopping: Promise<void> | undefined
    runtime.onBotShareHostKeyReady(() => {
      stopping = server.stop()
    })
    try {
      if (saved) {
        new DeviceRegistry(path).addDevice('CLI', 'runtime')
      }
      await expect(server.start()).rejects.toThrow('stopping')
      await stopping
      expect(readRuntimeMetadata(path)).toBeNull()
      if (saved) {
        expect(attempt?.getBoundWebSocketHost()).toBeNull()
      }
      expect(server.current).toBeUndefined()
    } finally {
      await server.stop()
      await rm(path, { recursive: true, force: true })
    }
  }
)
