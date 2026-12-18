import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished, vi } from 'vitest'
import WebSocket from 'ws'
import * as secureWrite from '../../../../shared/secure-storage/secure-file-async-write'
import {
  clearHostQuitPending,
  markHostQuitPending
} from '../../../startup/quit/host-shutdown-state'
import { OrcaRuntimeService } from '../../orca-runtime'
import { BotShareDeviceStore } from './pairing/bot-share-device-store'
import { DeviceRegistry } from './pairing/device-registry'
import { writeNewE2EEKeypair } from './pairing/e2ee-keypair'
import { readRuntimeMetadata, writeRuntimeMetadata } from './runtime-metadata'
import { OrcaRuntimeRpcServer } from './runtime-rpc'
import { DesktopRuntimeRpcServer } from './runtime-rpc-desktop'
import type { MobileRelayPairingProvider } from './runtime-rpc-pairing-types'
import { sendRequest } from './runtime-rpc-test-harness'

async function profile() {
  const userDataPath = await mkdtemp(join(tmpdir(), 'orca-rpc-'))
  const runtime = new OrcaRuntimeService()
  const options = { runtime, userDataPath, enableWebSocket: true, wsPort: 0 }
  onTestFinished(() => rm(userDataPath, { recursive: true, force: true }))
  return options
}

it.each(['retry', 'watch'])('closes a superseded listener before discovery %s', async (via) => {
  const options = await profile()
  const { userDataPath } = options
  const desktop = new DesktopRuntimeRpcServer(options, null, () => {})
  onTestFinished(() => desktop.stop())
  await desktop.start()
  const local = readRuntimeMetadata(userDataPath)!
  const file = join(userDataPath, 'orca-e2ee-keypair.json')
  const accepted = await readFile(file)
  const lock = new DatabaseSync(join(userDataPath, 'orca-runtime.json.lock'))
  let server: OrcaRuntimeRpcServer
  let endpoint: string
  try {
    if (via === 'retry') {
      lock.exec('BEGIN IMMEDIATE')
    }
    server = await desktop.pairing()
    endpoint = server.getWebSocketEndpoint()!
    expect(endpoint).toMatch(/^ws:/)
    writeNewE2EEKeypair(userDataPath)
  } finally {
    lock.close()
  }
  if (via === 'watch') {
    writeRuntimeMetadata(userDataPath, { ...local, pid: -1 })
    await server.checkRuntimeMetadataOwnership()
  } else {
    await vi.waitFor(() => expect(server.getWebSocketEndpoint()).toBeNull())
  }
  expect(readRuntimeMetadata(userDataPath)).toEqual(local)
  const unavailable = await desktop.pairing()
  expect(unavailable.createPairingOffer({ address: '127.0.0.1' })).toMatchObject({
    available: false,
    reason: 'e2ee_key_unavailable'
  })
  expect(new DeviceRegistry(userDataPath).listDevices()).toEqual([])
  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(endpoint)
    ws.once('error', () => resolve())
    ws.once('open', () => {
      ws.close()
      reject(new Error('Superseded listener accepted a connection'))
    })
  })
  await writeFile(file, accepted)
  const [first, second] = await Promise.all([desktop.pairing(), desktop.pairing()])
  expect(first).toBe(second)
  expect(first.getWebSocketEndpoint()).toBe(endpoint)
  expect(readRuntimeMetadata(userDataPath)).toEqual({
    ...local,
    transports: [...local.transports, { kind: 'websocket', endpoint }]
  })
  expect(
    await sendRequest(local.transports[0]!.endpoint, {
      id: 'status',
      method: 'status.get',
      authToken: local.authToken
    })
  ).toMatchObject({ ok: true })
})

const host = 'AbCdEf0123_-xyZ9'
const resume = (relayDeviceId: string) => ({
  relayHostId: host,
  relayDeviceId,
  ownerIdentityKey: 'owner'
})
const ask = {
  botId: 'bot',
  accountId: 'account',
  devicePublicKey: Buffer.alloc(32, 3).toString('base64')
}

function pausedRelay(pauseAt = 1) {
  const now = 1_800_000_000_000
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  let calls = 0
  const waiting = Promise.withResolvers<string>()
  const release = Promise.withResolvers<void>()
  onTestFinished(() => {
    vi.useRealTimers()
    clearHostQuitPending()
    release.resolve()
  })
  const provider: MobileRelayPairingProvider = {
    async createPairingRelay(relayDeviceId) {
      if (++calls === pauseAt) {
        waiting.resolve(relayDeviceId)
        await release.promise
      }
      const binding = { ...resume(relayDeviceId), inviteExpiresAt: now + 60_000 }
      return {
        relay: {
          v: 1,
          directorUrl: 'https://relay.example',
          cellUrl: 'https://cell.example',
          assignmentEpoch: 1,
          relayHostId: host,
          inviteToken: 'A'.repeat(43),
          inviteExpiresAt: binding.inviteExpiresAt,
          e2eeFraming: 2
        },
        binding
      }
    },
    onDeviceRevokeQueued: () => {},
    getEndpoints: async () => {
      throw new Error('unused')
    },
    provisionRelay: async () => {
      throw new Error('unused')
    }
  }
  return { provider, waiting, release }
}

it.each(['installation', 'mint'])(
  'rejects a bot share when quit starts during Relay %s',
  async (phase) => {
    const options = await profile()
    const desktop = new DesktopRuntimeRpcServer(options, null, () => {})
    onTestFinished(() => desktop.stop())
    await desktop.start()
    const server = await desktop.pairing()
    const { provider, waiting, release } = pausedRelay()
    server.setMobileRelayPairingProviderInstaller(async () => {
      if (phase === 'installation') {
        waiting.resolve('')
        await release.promise
      }
      server.setMobileRelayPairingProvider(provider)
    })
    const pending = options.runtime.botShareDevices!.mintBotShareOffer(ask)
    const id = await waiting.promise
    markHostQuitPending()
    release.resolve()
    await expect(pending).rejects.toThrow('share_offer_unavailable')
    const stored = new BotShareDeviceStore(options.userDataPath, () => true)
    if (phase === 'installation') {
      expect(stored.list()).toEqual([])
    } else {
      expect(stored.get(id)?.relayBinding).toBeUndefined()
      clearHostQuitPending()
      expect((await server.mintBotShareOffer(ask)).deviceId).toBe(id)
      expect(server.getRelayRevokeOutbox().pendingFor('owner', host)).toEqual([])
    }
  }
)

async function relaySession(pauseAt = 1) {
  const options = await profile()
  const server = new OrcaRuntimeRpcServer(options)
  onTestFinished(() => server.stop())
  const relay = pausedRelay(pauseAt)
  server.setMobileRelayPairingProvider(relay.provider)
  await server.start()
  const revokes = () => server.getRelayRevokeOutbox().pendingFor('owner', host)
  return { server, userDataPath: options.userDataPath, revokes, ...relay }
}

it('preserves a teammate’s resume credential when a repeat invite is canceled', async () => {
  const { server, waiting, release, revokes } = await relaySession(2)
  const { deviceId } = await server.mintBotShareOffer(ask)
  await server.setRelayDeviceBinding(deviceId, resume(deviceId))
  const pending = server.mintBotShareOffer(ask)
  expect(await waiting.promise).toBe(deviceId)
  markHostQuitPending()
  release.resolve()
  await expect(pending).rejects.toThrow('share_offer_unavailable')
  clearHostQuitPending()
  expect(server.getBotShareDevices()?.get(deviceId)?.relayBinding).toEqual(resume(deviceId))
  expect(revokes()).toEqual([])
})

it('keeps a replacement invite for the same key when the old session settles', async () => {
  const { server, waiting, release, revokes } = await relaySession()
  const pending = server.mintBotShareOffer(ask)
  const deviceId = await waiting.promise
  await server.stop()
  await server.start()
  expect((await server.mintBotShareOffer(ask)).deviceId).toBe(deviceId)
  release.resolve()
  await expect(pending).rejects.toThrow('share_offer_unavailable')
  expect(revokes()).toEqual([])
})

it('never publishes a stopped store’s staged binding over a replacement', async () => {
  const { server, userDataPath, waiting, release } = await relaySession()
  const old = server.getBotShareDevices()!
  const pending = server.mintBotShareOffer(ask)
  const id = await waiting.promise
  const write = secureWrite.writeSecureFileAsync
  const staged = Promise.withResolvers<void>()
  const flush = Promise.withResolvers<void>()
  const spy = vi
    .spyOn(secureWrite, 'writeSecureFileAsync')
    .mockImplementationOnce(async (...args) => {
      staged.resolve()
      await flush.promise
      return write(...args)
    })
  onTestFinished(() => {
    flush.resolve()
    spy.mockRestore()
  })
  release.resolve()
  await staged.promise
  await server.stop()
  await server.start()
  const current = server.getBotShareDevices()!
  await current.remove(id)
  const next = await current.add({ ...old.get(id)!, botId: 'other' })
  flush.resolve()
  await expect(pending).rejects.toThrow('share_offer_unavailable')
  expect(old.get(id)?.relayBinding).toBeUndefined()
  expect(new BotShareDeviceStore(userDataPath, () => true).list()).toEqual([next])
})

const mobile = { exposure: 'as-bound', reach: 'relay' } as const
const superseded = { available: false, relayFailure: { code: 'relay_request_superseded' } }

it('revokes a late mobile invite without writing into the restarted registry', async () => {
  const { server, userDataPath, waiting, release, revokes } = await relaySession()
  const pending = server.createMobilePairingOffer({ exposure: 'as-bound' })
  const id = await waiting.promise
  await server.stop()
  await server.start()
  release.resolve()
  await expect(pending).resolves.toMatchObject(superseded)
  expect(revokes()).toMatchObject([{ relayDeviceId: id }])
  expect(new DeviceRegistry(userDataPath).listDevices()).toEqual([])
})

it.each(['original', 'replacement', 'disk'])(
  'respects a phone sighting in the %s registry after stop',
  async (source) => {
    const { server, userDataPath, waiting, release, revokes } = await relaySession(2)
    const first = await server.createMobilePairingOffer(mobile)
    const pending = server.createMobilePairingOffer(mobile)
    const id = await waiting.promise
    expect(first).toMatchObject({ available: true, deviceId: id })
    if (source === 'original') {
      server.getDeviceRegistry()!.updateLastSeen(id)
      await server.setRelayDeviceBinding(id, resume(id))
    }
    await server.stop()
    if (source === 'replacement') {
      await server.start()
      server.getDeviceRegistry()!.updateLastSeen(id)
    } else if (source === 'disk') {
      new DeviceRegistry(userDataPath).updateLastSeen(id)
    }
    release.resolve()
    await expect(pending).resolves.toMatchObject(superseded)
    expect(new DeviceRegistry(userDataPath).getDevice(id)?.lastSeenAt).toBeGreaterThan(0)
    expect(revokes()).toEqual([])
  }
)

it.each(['stop', 'provider'])(
  'retires only the abandoned mobile grant when binding triggers %s cancellation',
  async (cause) => {
    const { server, provider, userDataPath, waiting, release, revokes } = await relaySession()
    let stopping: Promise<void> | undefined
    provider.onDemandStateChanged = () => {
      if (cause === 'stop') {
        stopping = server.stop()
      } else {
        server.setMobileRelayPairingProvider(null)
      }
    }
    const pending = server.createMobilePairingOffer(mobile)
    const id = await waiting.promise
    release.resolve()
    await expect(pending).resolves.toMatchObject(superseded)
    await stopping
    expect(revokes()).toMatchObject([{ relayDeviceId: id }])
    expect(new DeviceRegistry(userDataPath).listDevices()).toEqual([])
  }
)
