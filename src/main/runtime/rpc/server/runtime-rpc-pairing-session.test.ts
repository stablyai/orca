import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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

function pausedRelay() {
  const waiting = Promise.withResolvers<string>()
  const release = Promise.withResolvers<void>()
  onTestFinished(() => {
    clearHostQuitPending()
    release.resolve()
  })
  const provider: MobileRelayPairingProvider = {
    async createPairingRelay(relayDeviceId) {
      waiting.resolve(relayDeviceId)
      await release.promise
      return {
        relay: {
          v: 1,
          directorUrl: 'https://relay.example',
          cellUrl: 'https://cell.example',
          assignmentEpoch: 1,
          relayHostId: host,
          inviteToken: 'A'.repeat(43),
          inviteExpiresAt: 4_000_000_000_000,
          e2eeFraming: 2
        },
        binding: { relayHostId: host, relayDeviceId, ownerIdentityKey: 'owner' }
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
    const pending = options.runtime.botShareDevices!.mintBotShareOffer({
      botId: 'bot',
      accountId: 'account',
      devicePublicKey: Buffer.alloc(32, 3).toString('base64')
    })
    const id = await waiting.promise
    markHostQuitPending()
    release.resolve()
    await expect(pending).rejects.toThrow('share_offer_unavailable')
    const stored = new BotShareDeviceStore(options.userDataPath, () => true)
    if (phase === 'installation') {
      expect(stored.list()).toEqual([])
    } else {
      expect(stored.get(id)?.relayBinding).toBeUndefined()
      expect(server.getRelayRevokeOutbox().pendingFor('owner', host)).toMatchObject([
        { relayDeviceId: id }
      ])
    }
  }
)

it('revokes a late mobile invite without writing into the restarted registry', async () => {
  const options = await profile()
  const server = new OrcaRuntimeRpcServer(options)
  onTestFinished(() => server.stop())
  const { provider, waiting, release } = pausedRelay()
  server.setMobileRelayPairingProvider(provider)
  await server.start()
  const pending = server.createMobilePairingOffer({ exposure: 'as-bound' })
  const id = await waiting.promise
  await server.stop()
  await server.start()
  release.resolve()
  await expect(pending).resolves.toMatchObject({
    available: false,
    relayFailure: { code: 'relay_request_superseded' }
  })
  expect(server.getRelayRevokeOutbox().pendingFor('owner', host)).toMatchObject([
    { relayDeviceId: id }
  ])
  expect(new DeviceRegistry(options.userDataPath).listDevices()).toEqual([])
})
