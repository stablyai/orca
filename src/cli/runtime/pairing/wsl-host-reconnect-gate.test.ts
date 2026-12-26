// @orca-isolated-worker: the environment store fixture owns a real worker.
// #78581: the CLI dials a WSL host's saved loopback address itself, so while the host's bridge is down
// the desktop never heard the command. Real saved servers and a real refused dial; fake desktop and host.
import '../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  addWslHostEnvironment,
  refreshWslHostPairing
} from '../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-operations'
import { encodePairingOffer } from '../../../shared/remote-runtime/pairing/pairing'
import { RUNTIME_PROTOCOL_VERSION } from '../../../shared/remote-runtime/protocol/protocol-version'
import { RemoteRuntimeClientError } from '../../../shared/remote-runtime/remote-runtime-client-error'
import type * as RequestSocket from '../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { RuntimeClient } from '../client'
import { isReplyLost, isRequestUnsent } from '../connection/client-error-recovery'
import { RuntimeConnectionLostError } from '../connection/types'
import type * as ProfileMetadata from '../profile/metadata'

const RECONNECT = 'runtimeEnvironment.reconnectWslHost'

type World = {
  up: boolean
  fail: Error | null
  reply: unknown
  protocol: number
  dials: { method: string; credential: unknown; timeoutMs: number }[]
  desktop: null | {
    capabilities: string[]
    reconnect: () => { ok: boolean; result?: unknown }
  }
  asked: { method: string; params: unknown; timeoutMs: number }[]
}
const world = vi.hoisted((): World => ({
  up: false,
  fail: null,
  reply: null,
  protocol: 0,
  dials: [],
  desktop: null,
  asked: []
}))

vi.mock('../../../shared/remote-runtime/requests/remote-runtime-request-socket', async (load) => {
  const actual = await load<typeof RequestSocket>()
  return {
    sendRemoteRuntimeRequestOnSocket: async (
      ...args: Parameters<typeof actual.sendRemoteRuntimeRequestOnSocket>
    ) => {
      const [connection, method, , timeoutMs, , validateStatus] = args
      world.dials.push({ method, credential: connection.credential, timeoutMs })
      if (world.fail) {
        throw world.fail
      }
      if (!world.up || method === 'rpc.readStagedReply') {
        return await actual.sendRemoteRuntimeRequestOnSocket(...args)
      }
      const _meta = { runtimeId: 'wsl-runtime' }
      const status = {
        runtimeProtocolVersion: world.protocol,
        minCompatibleRuntimeClientVersion: world.protocol
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only the protocol version.
      validateStatus?.({ id: 's', ok: true, result: status as never, _meta })
      return world.reply ?? { id: 'r', ok: true, result: { ran: method }, _meta }
    }
  }
})
// Written without waiting, so it would race the temp folder's removal.
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-usage-record', () => ({
  recordRuntimeEnvironmentUsage: () => {}
}))
vi.mock('../profile/metadata', async (load) => ({
  ...(await load<typeof ProfileMetadata>()),
  readMetadata: () => {
    if (!world.desktop) {
      throw new Error('Orca is not running')
    }
    return { runtimeId: 'desktop' }
  }
}))
vi.mock('../connection/transport', () => ({
  sendRequest: async (_metadata: unknown, method: string, params: unknown, timeoutMs: number) => {
    if (method === 'status.get') {
      return { ok: true, result: { capabilities: world.desktop!.capabilities } }
    }
    if (method === 'worktree.ps') {
      const hostScope = { hostIds: ['local'], omittedHostIds: ['runtime:wsl:ubuntu'] }
      const result = { worktrees: [], totalCount: 0, truncated: false, hostScope }
      return { ok: true, result, _meta: { runtimeId: 'desktop' } }
    }
    if (method !== RECONNECT) {
      return { ok: false, error: { code: 'method_not_found', message: method } }
    }
    world.asked.push({ method, params, timeoutMs })
    return world.desktop!.reconnect()
  }
}))

const CONNECT_FAILED = {
  code: 'remote_runtime_unavailable',
  message: 'Could not connect to the remote Orca runtime.'
}
let userDataPath: string
let port: number

const pairing = (deviceToken: string, key = 1) =>
  encodePairingOffer({
    v: 2,
    endpoint: `ws://127.0.0.1:${port}`,
    publicKeyB64: Buffer.alloc(32, key).toString('base64'),
    deviceToken,
    pairedDeviceId: 'cli'
  })
const cli = (selector = 'Ubuntu (WSL)', timeoutMs = 10_000) =>
  new RuntimeClient(userDataPath, timeoutMs, null, selector, undefined, undefined, true)

async function closedPort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a TCP listener's address is an object.
  const { port: free } = server.address() as AddressInfo
  await new Promise((resolve) => server.close(resolve))
  return free
}

beforeEach(async () => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-cli-wsl-reconnect-'))
  port = await closedPort()
  const ports = { localPort: port, remotePort: 6768 }
  addWslHostEnvironment(userDataPath, {
    id: 'wsl:ubuntu',
    name: 'Ubuntu (WSL)',
    pairingCode: pairing('before'),
    record: { kind: 'wsl', distro: 'Ubuntu', ...ports }
  })
  Object.assign(world, {
    up: false,
    fail: null,
    reply: null,
    protocol: RUNTIME_PROTOCOL_VERSION,
    dials: [],
    asked: []
  })
  world.desktop = {
    capabilities: ['host.wsl-reconnect.v1'],
    reconnect: () => {
      world.up = true
      // The reconnect may pair with a replaced server.
      refreshWslHostPairing(userDataPath, 'wsl:ubuntu', { pairingCode: pairing('after'), ...ports })
      return { ok: true, result: { reconnected: true } }
    }
  }
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  process.exitCode = undefined
  await removeTempDirs([userDataPath])
})

it('asks the desktop to reconnect a WSL host that refused the dial, then runs the command once', async () => {
  await expect(cli().call('repo.list')).resolves.toMatchObject({ result: { ran: 'repo.list' } })
  expect(world.asked).toMatchObject([
    { method: RECONNECT, params: { environmentId: 'wsl:ubuntu' } }
  ])
  expect(world.dials.map(({ method, credential }) => [method, credential])).toEqual([
    ['repo.list', { kind: 'token', deviceToken: 'before' }],
    ['repo.list', { kind: 'token', deviceToken: 'after' }]
  ])
  // Both waits come out of the command's own timeout.
  expect(world.asked[0]!.timeoutMs).toBeLessThan(10_000)
  expect(world.dials[1]!.timeoutMs).toBeLessThan(10_000)
})

it('never sends a command again once the host answered the handshake', async () => {
  for (const pairingStage of ['host-identity', 'access-grant', 'runtime'] as const) {
    world.fail = new RemoteRuntimeClientError('remote_runtime_unavailable', 'lost', {
      pairingStage
    })
    const error = await cli()
      .call('repo.list')
      .catch((failure: unknown) => failure)
    expect(error).toMatchObject({ message: 'lost' })
    // Callers advise "it may still be running" on this class, so only a sent request may get it.
    expect(error instanceof RuntimeConnectionLostError).toBe(pairingStage === 'runtime')
  }
  expect(world.dials).toHaveLength(3)
  expect(world.asked).toEqual([])
})

it('does not treat a pre-send runtime-stage drop as RuntimeConnectionLostError', async () => {
  world.fail = new RemoteRuntimeClientError('remote_runtime_unavailable', 'lost during preflight', {
    pairingStage: 'runtime',
    data: { requestSent: false }
  })
  const error = await cli()
    .call('repo.list')
    .catch((failure: unknown) => failure)
  expect(error).toMatchObject({
    code: 'remote_runtime_unavailable',
    data: { requestSent: false }
  })
  expect(error).not.toBeInstanceOf(RuntimeConnectionLostError)
  expect(isRequestUnsent(error)).toBe(true)
  expect(isReplyLost(error)).toBe(false)
  expect(world.asked).toEqual([])
})

it('never sends a command again when its large reply cannot be fetched', async () => {
  world.up = true
  world.reply = {
    id: 'r',
    ok: false,
    error: { code: 'reply_staged', message: 'staged', data: { replyId: 'x', length: 10 } },
    _meta: { runtimeId: 'wsl-runtime' }
  }
  const error = await cli()
    .call('repo.list')
    .catch((failure: unknown) => failure)
  expect(error).toMatchObject(CONNECT_FAILED)
  expect(error).toBeInstanceOf(RuntimeConnectionLostError)
  expect(isReplyLost(error)).toBe(true)
  expect(isRequestUnsent(error)).toBe(false)
  expect(error).not.toHaveProperty('data.requestSent')
  expect(world.dials.map(({ method }) => method)).toEqual(['repo.list', 'rpc.readStagedReply'])
  expect(world.asked).toEqual([])
})
