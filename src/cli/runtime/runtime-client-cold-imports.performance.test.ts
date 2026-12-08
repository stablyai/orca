// Perf contract for lazy-loading cold offline-launch and remote-compat dependency trees in RuntimeClient:
// instantiating RuntimeClient and running routine local Unix-socket RPCs must not evaluate open-local-orca,
// remote-runtime-compat-gate, runtime-remote-pairing, or runtime-environment-usage-record.
import type * as ChildProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PairedRuntimeConnection } from '../../shared/remote-runtime/pairing/paired-runtime-connection'
import type {
  RuntimeOrchestrationEnvelope,
  RuntimeRequestSelection,
  RuntimeRpcResponse
} from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { RUNTIME_PROTOCOL_VERSION } from '../../shared/remote-runtime/protocol/protocol-version'
import type * as OpenLocalOrca from './app-launch/open-local-orca'
import type * as RemoteRuntimeCompatGateModule from './connection/remote-runtime-compat-gate'
import type * as RuntimeRemotePairing from './pairing/runtime-remote-pairing'
import type * as RuntimeEnvironmentUsageRecord from '../../shared/remote-runtime/host-store/runtime-environment-usage-record'

type SocketResponder = (request: { id: string; method: string }) => Record<string, unknown>

function remoteResultFor(method: string): Record<string, unknown> {
  if (method === 'bot.list') {
    return { bots: ['remote-alpha'] }
  }
  if (method === 'project.list') {
    return { projects: ['orca'] }
  }
  if (method === 'worktree.list') {
    return { worktrees: ['main'] }
  }
  return { method }
}

const hoisted = vi.hoisted(() => {
  const socketState: { respond: SocketResponder | null } = { respond: null }
  return {
    coldModuleLoads: {
      openLocalOrca: 0,
      remoteCompatGate: 0,
      remotePairing: 0,
      environmentUsageRecord: 0
    },
    socketState,
    spawnMock: vi.fn(
      (_command: string, _args: string[], _options: { env?: NodeJS.ProcessEnv }) => ({
        once: vi.fn(),
        unref: vi.fn()
      })
    ),
    sendWebSocketRequest: vi.fn(
      async (
        _connection: PairedRuntimeConnection,
        method: string,
        _params: unknown,
        _timeoutMs: number,
        _envelope?: RuntimeOrchestrationEnvelope,
        _signal?: AbortSignal
      ): Promise<RuntimeRpcResponse<unknown>> => ({
        id: `ws-direct-${method}`,
        ok: true,
        result: remoteResultFor(method),
        _meta: { runtimeId: 'rt-remote-1' }
      })
    ),
    sendWebSocketRequestWithStatusPreflight: vi.fn(
      async (
        connection: PairedRuntimeConnection,
        method: string,
        _params: unknown,
        _timeoutMs: number,
        validateStatus: (response: RuntimeRpcResponse<RuntimeStatus>) => void,
        _envelope?: RuntimeOrchestrationEnvelope,
        _requestSelection?: RuntimeRequestSelection,
        _signal?: AbortSignal
      ): Promise<RuntimeRpcResponse<unknown>> => {
        const incompatible = connection.endpoint.includes('incompatible')
        validateStatus({
          id: 'ws-status-preflight',
          ok: true,
          result: {
            runtimeId: incompatible ? 'rt-old' : 'rt-remote-1',
            rendererGraphEpoch: 1,
            graphStatus: 'ready',
            authoritativeWindowId: 1,
            liveTabCount: 0,
            liveLeafCount: 0,
            runtimeProtocolVersion: incompatible ? 0 : RUNTIME_PROTOCOL_VERSION,
            minCompatibleRuntimeClientVersion: incompatible
              ? RUNTIME_PROTOCOL_VERSION + 1
              : RUNTIME_PROTOCOL_VERSION
          },
          _meta: { runtimeId: incompatible ? 'rt-old' : 'rt-remote-1' }
        })
        return {
          id: `ws-preflight-${method}`,
          ok: true,
          result: remoteResultFor(method),
          _meta: { runtimeId: 'rt-remote-1' }
        }
      }
    )
  }
})

class FakeLocalSocket extends EventEmitter {
  setEncoding = (): void => {}
  end = (): void => {}
  destroy = (): void => {}
  write = (raw: string): boolean => {
    const parsed: unknown = JSON.parse(raw)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'id' in parsed &&
      typeof parsed.id === 'string' &&
      'method' in parsed &&
      typeof parsed.method === 'string' &&
      hoisted.socketState.respond
    ) {
      const reply = hoisted.socketState.respond({ id: parsed.id, method: parsed.method })
      queueMicrotask(() => {
        this.emit('data', `${JSON.stringify(reply)}\n`)
      })
    }
    return true
  }
}

vi.mock('node:net', () => ({
  createConnection: vi.fn(() => {
    const socket = new FakeLocalSocket()
    queueMicrotask(() => {
      socket.emit('connect')
    })
    return socket
  })
}))

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof ChildProcess>()),
  spawn: hoisted.spawnMock
}))

vi.mock('./app-launch/open-local-orca', async (importOriginal) => {
  hoisted.coldModuleLoads.openLocalOrca += 1
  return await importOriginal<typeof OpenLocalOrca>()
})

vi.mock('./connection/remote-runtime-compat-gate', async (importOriginal) => {
  hoisted.coldModuleLoads.remoteCompatGate += 1
  return await importOriginal<typeof RemoteRuntimeCompatGateModule>()
})

vi.mock('./pairing/runtime-remote-pairing', async (importOriginal) => {
  hoisted.coldModuleLoads.remotePairing += 1
  return await importOriginal<typeof RuntimeRemotePairing>()
})

vi.mock(
  '../../shared/remote-runtime/host-store/runtime-environment-usage-record',
  async (importOriginal) => {
    hoisted.coldModuleLoads.environmentUsageRecord += 1
    return await importOriginal<typeof RuntimeEnvironmentUsageRecord>()
  }
)

vi.mock('./connection/websocket-transport', () => ({
  sendWebSocketRequest: hoisted.sendWebSocketRequest,
  sendWebSocketRequestWithStatusPreflight: hoisted.sendWebSocketRequestWithStatusPreflight
}))

function localTransportFor(userDataPath: string) {
  return process.platform === 'win32'
    ? { kind: 'named-pipe' as const, endpoint: '\\\\.\\pipe\\orca-test-runtime' }
    : { kind: 'unix' as const, endpoint: join(userDataPath, 'orca.sock') }
}

function writeLocalMetadata(userDataPath: string, runtimeId: string, pid: number): void {
  writeFileSync(
    join(userDataPath, 'orca-runtime.json'),
    JSON.stringify({
      runtimeId,
      pid,
      transports: [localTransportFor(userDataPath)],
      authToken: 'test-auth-token',
      startedAt: 1_700_000_000_000
    })
  )
}

const tempDirs: string[] = []
const closeCallbacks = new Set<() => Promise<void>>()

describe('RuntimeClient cold-import deferral', () => {
  let userDataPath: string

  beforeEach(() => {
    vi.resetModules()
    hoisted.coldModuleLoads.openLocalOrca = 0
    hoisted.coldModuleLoads.remoteCompatGate = 0
    hoisted.coldModuleLoads.remotePairing = 0
    hoisted.coldModuleLoads.environmentUsageRecord = 0
    hoisted.socketState.respond = null
    hoisted.spawnMock.mockReset().mockImplementation(() => ({
      once: vi.fn(),
      unref: vi.fn()
    }))
    hoisted.sendWebSocketRequest.mockClear()
    hoisted.sendWebSocketRequestWithStatusPreflight.mockClear()

    userDataPath = mkdtempSync(join(tmpdir(), 'orca-client-cold-'))
    tempDirs.push(userDataPath)

    vi.stubEnv('ORCA_CLI_ELECTRON_EXECUTABLE', '')
    vi.stubEnv('ORCA_TERMINAL_HANDLE', '')
    vi.stubEnv('ORCA_RUNTIME_SOURCE_ID', '')
    vi.stubEnv('ORCA_RUNTIME_SOURCE_INCARNATION', '')
    vi.stubEnv('ORCA_RUNTIME_SOURCE_PROFILE_PATH', '')
    vi.stubEnv('ORCA_PAIRING_CODE', '')
    vi.stubEnv('ORCA_REMOTE_PAIRING', '')
    vi.stubEnv('ORCA_ENVIRONMENT', '')
    vi.stubEnv('ORCA_USER_DATA_PATH', userDataPath)

    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(1_700_000_000_000)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  afterAll(async () => {
    for (const close of closeCallbacks) {
      await close()
    }
    closeCallbacks.clear()
  })

  it('executes a local Unix-socket RPC without loading offline-launch or remote-compat modules', async () => {
    writeLocalMetadata(userDataPath, 'rt-local-1', process.pid)
    hoisted.socketState.respond = ({ id }) => ({
      id,
      ok: true,
      result: { bots: ['alpha'] },
      _meta: { runtimeId: 'rt-local-1' }
    })

    const { RuntimeClient } = await import('./client.js')
    const client = new RuntimeClient(userDataPath, 5_000, null, null)
    const response = await client.call<{ bots: string[] }>('bot.list', { limit: 1 })

    expect(response).toMatchObject({
      ok: true,
      result: { bots: ['alpha'] },
      _meta: { runtimeId: 'rt-local-1' }
    })
    expect(hoisted.coldModuleLoads).toEqual({
      openLocalOrca: 0,
      remoteCompatGate: 0,
      remotePairing: 0,
      environmentUsageRecord: 0
    })
  })

  it('loads openLocalOrca on demand and launches Orca when openOrca finds no running runtime', async () => {
    vi.stubEnv('ORCA_OPEN_COMMAND', '')
    vi.stubEnv('ORCA_APP_EXECUTABLE', '/opt/orca/orca')

    const launched = Promise.withResolvers<void>()
    hoisted.spawnMock.mockImplementation(() => {
      writeLocalMetadata(userDataPath, 'rt-launched', process.pid)
      launched.resolve()
      return { once: vi.fn(), unref: vi.fn() }
    })
    hoisted.socketState.respond = ({ id }) => ({
      id,
      ok: true,
      result: {
        runtimeId: 'rt-launched',
        rendererGraphEpoch: 1,
        graphStatus: 'ready',
        authoritativeWindowId: 1,
        desktopWindowStatus: 'available',
        liveTabCount: 0,
        liveLeafCount: 0
      },
      _meta: { runtimeId: 'rt-launched' }
    })

    const { RuntimeClient } = await import('./client.js')
    const client = new RuntimeClient(userDataPath, 5_000, null, null)
    const opening = client.openOrca(5_000)

    await launched.promise
    await vi.advanceTimersByTimeAsync(250)
    const status = await opening

    expect(hoisted.spawnMock).toHaveBeenCalledTimes(1)
    expect(hoisted.spawnMock.mock.calls[0]?.[0]).toBe('/opt/orca/orca')
    expect(status.result.app).toEqual({
      running: true,
      pid: process.pid,
      desktopWindowStatus: 'available'
    })
    expect(status.result.runtime.runtimeId).toBe('rt-launched')
    expect(hoisted.coldModuleLoads).toEqual({
      openLocalOrca: 1,
      remoteCompatGate: 0,
      remotePairing: 0,
      environmentUsageRecord: 0
    })
  })

  it('enforces remote compatibility, shares one gate across concurrent calls, and records usage', async () => {
    const { closeAdmittedEnvironmentStore, useInlineEnvironmentStoreForCli } =
      await import('../../shared/remote-runtime/host-store/runtime-environment-store-execution.js')
    closeCallbacks.add(closeAdmittedEnvironmentStore)
    useInlineEnvironmentStoreForCli()
    const { addEnvironmentFromPairingCode, listEnvironments } =
      await import('../../shared/remote-runtime/host-store/runtime-environment-store.js')
    const { encodePairingOffer } = await import('../../shared/remote-runtime/pairing/pairing.js')
    const { RuntimeClient } = await import('./client.js')

    const incompatiblePairing = encodePairingOffer({
      v: 2,
      endpoint: 'wss://incompatible.example/runtime',
      publicKeyB64: Buffer.alloc(32, 3).toString('base64'),
      deviceToken: 'token-incompat'
    })
    const incompatibleClient = new RuntimeClient(userDataPath, 5_000, incompatiblePairing, null)
    await expect(incompatibleClient.call('bot.list')).rejects.toMatchObject({
      code: 'incompatible_runtime'
    })
    hoisted.sendWebSocketRequestWithStatusPreflight.mockClear()
    hoisted.sendWebSocketRequest.mockClear()

    const compatiblePairing = encodePairingOffer({
      v: 2,
      endpoint: 'wss://compatible.example/runtime',
      publicKeyB64: Buffer.alloc(32, 7).toString('base64'),
      deviceToken: 'token-compat'
    })
    const env = await addEnvironmentFromPairingCode(userDataPath, {
      name: 'remote-box',
      pairingCode: compatiblePairing
    })

    const remoteClient = new RuntimeClient(userDataPath, 5_000, null, env.id)
    const [botsResponse, projectsResponse] = await Promise.all([
      remoteClient.call<{ bots: string[] }>('bot.list'),
      remoteClient.call<{ projects: string[] }>('project.list')
    ])
    expect(botsResponse.result).toEqual({ bots: ['remote-alpha'] })
    expect(projectsResponse.result).toEqual({ projects: ['orca'] })
    expect(
      hoisted.sendWebSocketRequestWithStatusPreflight.mock.calls.length
    ).toBeGreaterThanOrEqual(1)

    hoisted.sendWebSocketRequestWithStatusPreflight.mockClear()
    hoisted.sendWebSocketRequest.mockClear()

    const worktreesResponse = await remoteClient.call<{ worktrees: string[] }>('worktree.list')
    expect(worktreesResponse.result).toEqual({ worktrees: ['main'] })
    expect(hoisted.sendWebSocketRequestWithStatusPreflight).toHaveBeenCalledTimes(0)
    expect(hoisted.sendWebSocketRequest).toHaveBeenCalledTimes(1)

    const saved = await listEnvironments(userDataPath)
    expect(saved.find((entry) => entry.id === env.id)?.runtimeId).toBe('rt-remote-1')
    expect(hoisted.coldModuleLoads).toEqual({
      openLocalOrca: 0,
      remoteCompatGate: 1,
      remotePairing: 1,
      environmentUsageRecord: 1
    })
  })

  it('returns an arrived remote reply and logs a warning when loading environment usage bookkeeping fails', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { closeAdmittedEnvironmentStore, useInlineEnvironmentStoreForCli } =
      await import('../../shared/remote-runtime/host-store/runtime-environment-store-execution.js')
    closeCallbacks.add(closeAdmittedEnvironmentStore)
    useInlineEnvironmentStoreForCli()
    const { addEnvironmentFromPairingCode } =
      await import('../../shared/remote-runtime/host-store/runtime-environment-store.js')
    const { encodePairingOffer } = await import('../../shared/remote-runtime/pairing/pairing.js')
    const { RuntimeClient } = await import('./client.js')

    const compatiblePairing = encodePairingOffer({
      v: 2,
      endpoint: 'wss://compatible.example/runtime',
      publicKeyB64: Buffer.alloc(32, 9).toString('base64'),
      deviceToken: 'token-mid-update'
    })
    const env = await addEnvironmentFromPairingCode(userDataPath, {
      name: 'updating-box',
      pairingCode: compatiblePairing
    })

    const remoteClient = new RuntimeClient(userDataPath, 5_000, null, env.id)
    await remoteClient.call<{ bots: string[] }>('bot.list')

    const usageMod =
      await import('../../shared/remote-runtime/host-store/runtime-environment-usage-record.js')
    vi.doMock(
      '../../shared/remote-runtime/host-store/runtime-environment-usage-record',
      async () => {
        throw new Error('MODULE_NOT_FOUND: runtime-environment-usage-record replaced during update')
      }
    )
    try {
      const reply = await remoteClient.call<{ worktrees: string[] }>('worktree.list')
      expect(reply.result).toEqual({ worktrees: ['main'] })
      expect(warnSpy).toHaveBeenCalledTimes(1)
      expect(warnSpy).toHaveBeenCalledWith(
        `Skipped last-used bookkeeping for runtime environment ${env.id}:`,
        expect.stringContaining('error when mocking a module')
      )
    } finally {
      vi.doMock(
        '../../shared/remote-runtime/host-store/runtime-environment-usage-record',
        () => usageMod
      )
    }
  })
})
