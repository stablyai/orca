// A media URL follows its paired computer: it survives a reconnect and ends with the pairing.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  RUNTIME_MEDIA_STREAM_PATH,
  type RuntimeMediaStreamGrant
} from '#shared/file-preview/runtime-media-stream'
import { RemoteRuntimeSharedControlConnection } from '#shared/remote-runtime/control/remote-runtime-shared-control-connection'
import {
  pairedRuntimeConnectionFromOffer,
  type PairedRuntimeConnection
} from '#shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '#shared/remote-runtime/pairing/pairing'
import { OrcaRuntimeService } from '../../orca-runtime'
import { DeviceRegistry } from './pairing/device-registry'
import { OrcaRuntimeRpcServer } from './runtime-rpc'
import { waitFor } from './runtime-rpc-test-harness'

let userDataPath: string
let runtime: OrcaRuntimeService
let server: OrcaRuntimeRpcServer
let deviceId: string
let pairing: PairedRuntimeConnection
let origin: string
const clients: RemoteRuntimeSharedControlConnection[] = []

const connect = (): RemoteRuntimeSharedControlConnection => {
  const client = new RemoteRuntimeSharedControlConnection(pairing)
  clients.push(client)
  return client
}

const openUrl = async (client: RemoteRuntimeSharedControlConnection): Promise<string> => {
  const reply = await client.request<RuntimeMediaStreamGrant>(
    'files.openMediaStream',
    { worktree: 'id:wt', relativePath: 'clip.mp4' },
    5000
  )
  if (!reply.ok) {
    throw new Error(reply.error.message)
  }
  return `${origin}${RUNTIME_MEDIA_STREAM_PATH}${reply.result.token}`
}

const statusOf = async (url: string): Promise<number> =>
  (await fetch(url, { method: 'HEAD' })).status

beforeEach(async () => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-media-stream-access-'))
  runtime = new OrcaRuntimeService()
  vi.spyOn(runtime, 'statRuntimeFile').mockResolvedValue({
    size: 10,
    isDirectory: false,
    mtime: 1,
    mode: 0o644
  })
  server = new OrcaRuntimeRpcServer({ runtime, userDataPath, enableWebSocket: true, wsPort: 0 })
  await server.start()
  const offer = server.createPairingOffer({ address: '127.0.0.1', scope: 'runtime', name: 'Mac' })
  if (!offer.available) {
    throw new Error('WebSocket pairing unavailable')
  }
  deviceId = offer.deviceId
  const parsed = parsePairingCode(offer.pairingUrl)!
  pairing = pairedRuntimeConnectionFromOffer(parsed)
  origin = parsed.endpoint.replace(/^ws/, 'http').replace(/\/+$/, '')
})

afterEach(async () => {
  vi.useRealTimers()
  for (const client of clients.splice(0)) {
    client.close()
  }
  await server.stop()
  vi.restoreAllMocks()
  rmSync(userDataPath, { recursive: true, force: true })
})

it('stops serving an unpaired computer at once', async () => {
  const url = await openUrl(connect())
  expect(await statusOf(url)).toBe(200)
  expect(server.revokeRuntimeAccess(deviceId)).toBe(true)
  expect(await statusOf(url)).toBe(404)
})

it('keeps the URL of a computer that reconnects within the grace', async () => {
  const client = connect()
  const url = await openUrl(client)
  const wiring = server.getMobileSocketWiring()!
  client.close()
  await waitFor(() => wiring.connectionCount === 0)
  expect(await connect().request('status.get', null, 5000)).toMatchObject({ ok: true })
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 })
  expect(await statusOf(url)).toBe(200)
})

it('cuts off the socket and saved URL when another process removes the pairing', async () => {
  const url = await openUrl(connect())
  expect(await statusOf(url)).toBe(200)
  const registry = server.getDeviceRegistry()!
  expect(new DeviceRegistry(userDataPath).removeDevice(deviceId)).toBe(true)
  registry.listDevices({ fresh: true })
  expect(registry.getDevice(deviceId)).toBeNull()
  expect(await statusOf(url)).toBe(404)
  await waitFor(() => server.getMobileSocketWiring()!.connectionCount === 0)
})

it('never turns a socket-bound terminal grant into a URL that outlives it', async () => {
  vi.spyOn(runtime, 'statTerminalArtifact').mockResolvedValue({
    size: 10,
    isDirectory: false,
    mtime: 1,
    ctime: 1
  })
  const params = {
    worktree: 'id:wt',
    grantId: 'grant',
    absolutePath: join(userDataPath, 'clip.mp4')
  }
  const client = connect()
  expect(await client.request('files.statTerminalArtifact', params, 5000)).toMatchObject({
    ok: true,
    result: { size: 10 }
  })
  expect(await client.request('files.openMediaStream', params, 5000)).toMatchObject({ ok: false })
})
