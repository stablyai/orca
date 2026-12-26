import { access, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DaemonRequestTimeoutError } from '../../daemon/protocol/daemon-errors'
import { ProviderRelayRefusedError } from '../../daemon/protocol/provider-relay-refusal'
import type { ProviderRelayInfo } from '../../daemon/protocol/daemon-provider-relay-protocol'
import type { DaemonClient } from '../../daemon/transport/client/daemon-client'
import { DaemonClientListeners } from '../../daemon/transport/client/daemon-client-listener-registry'
import {
  installProviderRelayRoute,
  takeProviderRelayRunPlacement
} from '../../provider-relay/app-provider-relays'
import { takeProviderRelayFrontPin } from '../../provider-relay/provider-relay-front-pins'
import { KeptProviderRelayUnreachableError } from '../../provider-relay/provider-relay-kept-rebind'
import { providerRelayLaunchClaimed } from '../../provider-relay/provider-relay-shared-agents'
import { AgyAccountSelection } from '../../antigravity/accounts/agy-account-selection'
import { AcpLaunchGate } from '../launch/acp-launch-gate'
import { AcpSharedServerPool } from './acp-shared-server-pool'

const tempDirs: string[] = []

vi.mock('../../daemon/executable-host/macos/daemon-mac-code-identity', () => ({
  inspectMacProcessCodeIdentity: async () => ({ identity: 'resolved' })
}))
vi.mock(import('../../provider-relay/provider-relay-exit-probes'), async (importOriginal) => ({
  ...(await importOriginal()),
  provenGone: async () => false
}))

afterEach(async () => {
  installProviderRelayRoute(null)
  takeProviderRelayFrontPin('chat-front-pinned')
  takeProviderRelayFrontPin('chat-aborted-pin')
  for (const id of ['chat-1', 'chat-2', 'chat-a', 'chat-b', 'chat-r1', 'chat-r2']) {
    takeProviderRelayRunPlacement(id)
  }
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const makeTempDir = async (prefix: string): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}
const makeDirs = (prefix: string) =>
  Promise.all([makeTempDir(`${prefix}-`), makeTempDir(`${prefix}-home-`)])
const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false
  )
const newPool = () => new AcpSharedServerPool({ relayOwnership: true })
const defer = () => Promise.withResolvers<void>()

const fakeRelayInfo = (
  relayId: string,
  chatKey: string,
  agent: string,
  pid: number,
  spawnedAtMs: number,
  extra: Partial<ProviderRelayInfo> = {}
): ProviderRelayInfo => ({
  relayId,
  chatKey,
  agent,
  pid,
  spawnedAtMs,
  attached: false,
  nextSeq: 1,
  ackedSeq: 0,
  pendingCount: 0,
  exit: null,
  ...extra
})

type ListCall = { relayIds?: string[]; chatKeys?: string[]; spawnFenceProof?: true }
type FakeRelayDaemon = {
  client: DaemonClient
  relays: Map<string, ProviderRelayInfo>
  watermarkMs: number
  closeProvesExit: boolean
  failList: boolean
  emitExit: (relayId: string, code?: number | null) => void
  disconnect: (explicit?: boolean) => void
  reconnect: () => void
  closeCalls: string[]
  listCalls: ListCall[]
  spawnCalls: { chatKey: string; agent: string; env: Record<string, string> }[]
}

const readStringArray = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((e) => typeof e === 'string') ? value : undefined

function readSpecEnv(payload: Record<string, unknown> | undefined): Record<string, string> {
  const spec = payload?.spec
  const env = spec && typeof spec === 'object' && 'env' in spec ? spec.env : null
  if (!env || typeof env !== 'object') {
    return {}
  }
  return Object.fromEntries(
    Object.entries(env).filter((pair): pair is [string, string] => typeof pair[1] === 'string')
  )
}

function createFakeRelayDaemon(
  options: {
    instance?: string
    pid?: number
    startedAtMs?: number
    watermarkMs?: number
    spawnMode?: 'ok' | 'timeout' | 'refused' | 'unproven'
    closeProvesExit?: boolean
    failList?: boolean
    omitExitEvent?: boolean
    legacyNoFence?: boolean
    onBeforeSpawnReply?: (chatKey: string) => Promise<void>
    onBeforeAttachReply?: (relayId: string, chatKey: string) => Promise<void>
    onBeforeCloseReply?: (relayId: string) => Promise<void>
    onBeforeListReply?: (call: ListCall) => Promise<void>
  } = {}
): FakeRelayDaemon {
  const instance = options.instance ?? 'daemon-inst-1'
  const daemonPid = options.pid ?? process.pid
  const startedAtMs = options.startedAtMs ?? 123_456
  const eventListeners = new Set<(event: unknown) => void>()
  const disconnectListeners = new Set<(explicit: boolean) => void>()
  const relays = new Map<string, ProviderRelayInfo>()
  const closeCalls: string[] = []
  const listCalls: ListCall[] = []
  const spawnCalls: { chatKey: string; agent: string; env: Record<string, string> }[] = []
  let connected = true
  let nextRelay = 1

  const rawClient = {
    isConnected: () => connected,
    ensureConnectedWithin: async () => connected,
    ensureConnected: async () => {
      if (!connected) {
        throw new Error('fixture disconnected')
      }
    },
    getDaemonIdentity: () =>
      connected
        ? {
            launchNonce: instance,
            pid: daemonPid,
            startedAtMs,
            providerRelay: true,
            providerRelayKeep: true,
            protocolVersion: 99,
            appVersion: '1.0.0'
          }
        : null,
    onEvent: (listener: (event: unknown) => void) => {
      eventListeners.add(listener)
      return () => eventListeners.delete(listener)
    },
    connectedListeners: new DaemonClientListeners<() => void>(),
    onConnectionClosed: (listener: (explicit: boolean) => void) => {
      disconnectListeners.add(listener)
      return () => disconnectListeners.delete(listener)
    },
    request: async (type: string, payload?: Record<string, unknown>) => {
      if (!connected) {
        throw new Error('Not connected')
      }
      if (type === 'probeProviderCwd') {
        return { outcome: 'ok' }
      }
      if (type === 'relaySpawn') {
        const chatKey = String(payload?.chatKey ?? '')
        const agent = String(payload?.agent ?? '')
        spawnCalls.push({ chatKey, agent, env: readSpecEnv(payload) })
        await options.onBeforeSpawnReply?.(chatKey)
        if (options.spawnMode === 'timeout') {
          throw new DaemonRequestTimeoutError('relaySpawn')
        }
        if (options.spawnMode === 'unproven') {
          const relayId = `r-${nextRelay++}`
          relays.set(
            relayId,
            fakeRelayInfo(relayId, chatKey, agent, 8000 + nextRelay, state.watermarkMs, {
              exit: { code: 0, signal: null },
              treeCloseUnproven: true
            })
          )
          throw new ProviderRelayRefusedError('relay_spawn_unproven')
        }
        if (options.spawnMode === 'refused') {
          return { refused: 'unavailable' }
        }
        const relayId = `r-${nextRelay++}`
        const pid = 8000 + nextRelay
        relays.set(relayId, fakeRelayInfo(relayId, chatKey, agent, pid, state.watermarkMs))
        return { relayId, pid, daemonInstance: instance, releaseUsersRecorded: true }
      }
      if (type === 'relayAttach') {
        const relayId = String(payload?.relayId ?? '')
        const relay = relays.get(relayId)
        await options.onBeforeAttachReply?.(relayId, relay?.chatKey ?? '')
        if (!relay) {
          throw new ProviderRelayRefusedError('relay_not_found')
        }
        relay.attached = true
        return {
          relayId,
          pid: relay.pid ?? 8001,
          ackedSeq: 0,
          nextSeq: 1,
          pending: [],
          replayThroughSeq: 0,
          exit: null,
          maxClientRequestId: 0
        }
      }
      if (type === 'relayClose') {
        const relayId = String(payload?.relayId ?? '')
        closeCalls.push(relayId)
        await options.onBeforeCloseReply?.(relayId)
        if (state.closeProvesExit) {
          relays.delete(relayId)
          if (!options.omitExitEvent) {
            state.emitExit(relayId, 0)
          }
          return { closed: true }
        }
        return { closed: false }
      }
      if (type === 'relayList') {
        const relayIds = readStringArray(payload?.relayIds)
        const chatKeys = readStringArray(payload?.chatKeys)
        const spawnFenceProof: true | undefined =
          payload?.spawnFenceProof === true ? true : undefined
        const call: ListCall = { relayIds, chatKeys, spawnFenceProof }
        listCalls.push(call)
        await options.onBeforeListReply?.(call)
        if (state.failList) {
          throw new DaemonRequestTimeoutError('relayList')
        }
        let listed = [...relays.values()]
        if (relayIds !== undefined) {
          const allowed = new Set(relayIds)
          listed = listed.filter((entry) => allowed.has(entry.relayId))
        } else if (chatKeys !== undefined) {
          const allowed = new Set(chatKeys)
          listed = listed.filter((entry) => allowed.has(entry.chatKey))
        }
        return {
          daemonInstance: instance,
          listsChats: true,
          ...(spawnFenceProof && !options.legacyNoFence
            ? { spawnFencedThroughMs: state.watermarkMs }
            : {}),
          relays: listed.map((entry) => ({ ...entry }))
        }
      }
      return {}
    }
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test double for DaemonClient.
  const client = rawClient as unknown as DaemonClient
  const state: FakeRelayDaemon = {
    client,
    relays,
    watermarkMs: options.watermarkMs ?? 10_000,
    closeProvesExit: options.closeProvesExit ?? true,
    failList: options.failList ?? false,
    emitExit(relayId: string, code: number | null = 0) {
      const relay = relays.get(relayId)
      if (relay) {
        relays.delete(relayId)
      }
      for (const listener of eventListeners) {
        listener({
          type: 'event',
          event: 'relayExit',
          sessionId: relayId,
          payload: { code, signal: null }
        })
      }
    },
    disconnect(explicit = false) {
      connected = false
      for (const relay of relays.values()) {
        relay.attached = false
      }
      for (const listener of disconnectListeners) {
        listener(explicit)
      }
    },
    reconnect() {
      connected = true
    },
    closeCalls,
    listCalls,
    spawnCalls
  }
  return state
}

function installRoute(clients: DaemonClient[]): void {
  installProviderRelayRoute({
    current: async () => clients[0] ?? null,
    all: async () => clients,
    appVersion: '1.0.0',
    idleStopMs: () => null
  })
}

function openInput(
  dataDirectory: string,
  home: string,
  overrides: Partial<Parameters<AcpSharedServerPool['open']>[0]> = {}
): Parameters<AcpSharedServerPool['open']>[0] {
  return {
    launch: { command: '/usr/bin/agy', args: ['acp'], cwd: home, env: { HOME: home } },
    sessionId: 'chat-1',
    credentialStoreKey: home,
    options: {
      clientInfo: { name: 'orca-test', version: '1.0.0' },
      clientCapabilities: {},
      onClose: () => {},
      onExit: () => {}
    },
    accountKey: 'acct-1',
    privateTempDirectory: true,
    agent: 'antigravity',
    dataDirectory,
    ...overrides
  }
}

describe('acp-shared-server-relay', () => {
  it('keeps aborted in-flight spawn fenced in the account gate until exact-close proof', async () => {
    const [dataDirectory, home] = await makeDirs('orca-relay-f3a')
    const [spawnReceived, releaseSpawn] = [defer(), defer()]
    const daemon = createFakeRelayDaemon({
      closeProvesExit: false,
      onBeforeSpawnReply: async () => {
        spawnReceived.resolve()
        await releaseSpawn.promise
      }
    })
    installRoute([daemon.client])

    const selection = new AgyAccountSelection()
    selection.note({ selectedAccountId: 'acct-1', accounts: [{ id: 'acct-1', email: null }] })
    const gate = new AcpLaunchGate('Antigravity', selection.started)
    const pool = newPool()
    const openerAbort = new AbortController()
    const entered = gate.enter(openerAbort.signal)
    const openPromise = pool
      .open(openInput(dataDirectory, home, { launchGate: gate, signal: entered.signal }))
      .finally(() => entered.leave())

    await spawnReceived.promise
    openerAbort.abort(new Error('user aborted opener'))

    let accountChangeStarted = false
    const runAccountChange = () =>
      gate.run(
        async () => {},
        async () => {
          accountChangeStarted = true
        }
      )
    const accountChange = runAccountChange()
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve()
    }
    expect(accountChangeStarted).toBe(false)

    releaseSpawn.resolve()
    await expect(openPromise).rejects.toThrow()
    await expect(accountChange).rejects.toThrow('Antigravity could not be stopped on this host')
    expect(accountChangeStarted).toBe(false)
    expect(providerRelayLaunchClaimed(daemon.spawnCalls[0]!.chatKey)).toBe(false)

    await expect(
      pool.open(openInput(dataDirectory, home, { sessionId: 'chat-2' }))
    ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
    expect(daemon.spawnCalls).toHaveLength(1)
    expect(await pool.closeAll()).toBe(false)

    // Even if daemon clears the relay without emitting relayExit, sweep settles gate/selection/folder.
    daemon.relays.delete('r-1')
    const pool2 = newPool()
    expect(
      (await pool2.open(openInput(dataDirectory, home, { launchGate: gate }))).leaseId
    ).toBeTruthy()
    expect(await exists(daemon.spawnCalls[0]!.env.TMPDIR!)).toBe(false)
    daemon.closeProvesExit = true
    await pool2.closeAll()
    await runAccountChange()
    expect(accountChangeStarted).toBe(true)
  })
})
