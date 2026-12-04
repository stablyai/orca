import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV } from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  DaemonRequestTimeoutError,
  PROVIDER_RELAY_SPAWN_UNPROVEN
} from '../../daemon/protocol/daemon-errors'
import type { ProviderRelayInfo } from '../../daemon/protocol/daemon-provider-relay-protocol'
import type { DaemonClient } from '../../daemon/transport/client/daemon-client'
import {
  installProviderRelayRoute,
  takeProviderRelayRunPlacement
} from '../../provider-relay/app-provider-relays'
import {
  pinProviderRelayFront,
  ProviderRelayFrontMovedError,
  takeProviderRelayFrontPin
} from '../../provider-relay/provider-relay-front-pins'
import { KeptProviderRelayUnreachableError } from '../../provider-relay/provider-relay-kept-rebind'
import { listProviderRelayInstance } from '../../provider-relay/provider-relay-launch-inventory'
import { providerRelayLaunchClaimed } from '../../provider-relay/provider-relay-shared-agents'
import { AgyAccountSelection } from '../../antigravity/agy-account-selection'
import {
  ACP_KEPT_TEMP_OWNER_FILE,
  acpKeptTempRoot,
  acpKeptTempRootHasHeld,
  acpSharedRelayChatKeyForAttempt,
  parseAcpKeptTempOwner,
  type AcpKeptTempOwner
} from '../launch/acp-kept-temp-folders'
import { sweepAcpKeptTempRoot } from '../launch/acp-kept-temp-sweep'
import { AcpLaunchGate } from '../launch/acp-launch-gate'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import { acpCredentialStoreKey } from './acp-shared-server-key'
import { AcpSharedServerPool } from './acp-shared-server-pool'
import { acpSharedRelayAgent, launchRelayedSharedServerProcess } from './acp-shared-server-relay'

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

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false
  )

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

type ListCall = {
  relayIds?: string[]
  chatKeys?: string[]
  spawnFenceProof?: true
}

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

function readStringArray(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
    ? value
    : undefined
}

function readSpecEnv(payload: Record<string, unknown> | undefined): Record<string, string> {
  const spec = payload?.spec
  if (!spec || typeof spec !== 'object' || !('env' in spec)) {
    return {}
  }
  const env = spec.env
  if (!env || typeof env !== 'object') {
    return {}
  }
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string') {
      result[key] = value
    }
  }
  return result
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
          throw new Error(PROVIDER_RELAY_SPAWN_UNPROVEN)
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
          throw new Error('Relay not found')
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
        const spawnFenceProof = payload?.spawnFenceProof === true ? true : undefined
        const call = { relayIds, chatKeys, spawnFenceProof }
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
  it('writes kept owner metadata, records distinct per-chat leases, refuses front-pinned chats, and cleans up on proven exit', async () => {
    const dataDirectory = await makeTempDir('orca-relay-custody-')
    const home = await makeTempDir('orca-relay-home-')
    const daemon = createFakeRelayDaemon()
    installRoute([daemon.client])

    const pool = new AcpSharedServerPool({ relayOwnership: true })
    const lease1 = await pool.open(openInput(dataDirectory, home, { sessionId: 'chat-1' }))
    const lease2 = await pool.open(openInput(dataDirectory, home, { sessionId: 'chat-2' }))

    expect(daemon.spawnCalls).toHaveLength(1)
    expect(daemon.spawnCalls[0]?.agent).toBe(acpSharedRelayAgent('antigravity'))
    const tempFolder = daemon.spawnCalls[0]!.env.TMPDIR!
    expect(tempFolder).not.toContain('acp-temp')

    const owner = parseAcpKeptTempOwner(
      await readFile(join(tempFolder, ACP_KEPT_TEMP_OWNER_FILE), 'utf8')
    )
    expect(owner?.relayId).toBe('r-1')
    expect(owner?.daemon.instance).toBe('daemon-inst-1')
    expect(owner?.accountKey).toBe('acct-1')

    const p1 = takeProviderRelayRunPlacement('chat-1')
    const p2 = takeProviderRelayRunPlacement('chat-2')
    expect(p1.kind).toBe('relayed')
    expect(p2.kind).toBe('relayed')
    if (p1.kind === 'relayed' && p2.kind === 'relayed') {
      expect(p1.relayId).toBe('r-1')
      expect(p2.relayId).toBe('r-1')
      expect(p1.workload).toBeTruthy()
      expect(p2.workload).toBeTruthy()
      expect(p1.workload).not.toBe(p2.workload)
    }

    pinProviderRelayFront('chat-front-pinned', 'daemon-inst-1')
    await expect(
      pool.open(
        openInput(dataDirectory, home, {
          sessionId: 'chat-front-pinned',
          launch: {
            command: '/usr/bin/agy',
            args: ['acp'],
            cwd: home,
            env: { HOME: home }
          }
        })
      )
    ).rejects.toBeInstanceOf(ProviderRelayFrontMovedError)

    await pool.closeAll()
    expect(await exists(tempFolder)).toBe(false)
    expect(await exists(dirname(tempFolder))).toBe(false)
    expect(lease1.exited).toBe(true)
    expect(lease2.exited).toBe(true)
  })

  it('falls back cleanly without writing any kept folder when the daemon lacks spawnFenceProof', async () => {
    const dataDirectory = await makeTempDir('orca-relay-legacy-')
    const home = await makeTempDir('orca-relay-legacy-home-')
    const daemon = createFakeRelayDaemon({ legacyNoFence: true })
    installRoute([daemon.client])

    const result = await launchRelayedSharedServerProcess({
      launch: { command: '/usr/bin/agy', args: ['acp'], cwd: home, env: { HOME: home } },
      dataDirectory,
      agent: 'antigravity',
      credentialStoreKey: home,
      isCanceled: () => false
    })
    expect(result).toEqual({ kind: 'fallback' })
    expect(daemon.spawnCalls).toHaveLength(0)
    expect(await exists(join(dataDirectory, 'acp-kept-temp'))).toBe(false)
  })

  it('Finding 3A: keeps aborted in-flight spawn fenced in the account gate until exact-close proof', async () => {
    const dataDirectory = await makeTempDir('orca-relay-f3a-')
    const home = await makeTempDir('orca-relay-f3a-home-')
    const spawnReceived = Promise.withResolvers<void>()
    const releaseSpawn = Promise.withResolvers<void>()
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
    const pool = new AcpSharedServerPool({ relayOwnership: true })
    const openerAbort = new AbortController()
    const entered = gate.enter(openerAbort.signal)
    const openPromise = pool
      .open(
        openInput(dataDirectory, home, {
          launchGate: gate,
          signal: entered.signal
        })
      )
      .finally(() => entered.leave())

    await spawnReceived.promise
    openerAbort.abort(new Error('user aborted opener'))

    let accountChangeStarted = false
    const accountChange = gate.run(
      async () => {},
      async () => {
        accountChangeStarted = true
      }
    )

    // Account change must wait while spawn is still delayed on the daemon.
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve()
    }
    expect(accountChangeStarted).toBe(false)

    releaseSpawn.resolve()
    await expect(openPromise).rejects.toThrow()
    // Close proof fails first -> account change MUST refuse, and subsequent opens MUST be fenced.
    await expect(accountChange).rejects.toThrow('Antigravity could not be stopped on this host')
    expect(accountChangeStarted).toBe(false)
    const canceledChatKey = daemon.spawnCalls[0]!.chatKey
    expect(providerRelayLaunchClaimed(canceledChatKey)).toBe(false)

    // Reopening on the same store while unproven must NOT spawn a second concurrent writer.
    await expect(
      pool.open(openInput(dataDirectory, home, { sessionId: 'chat-2' }))
    ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
    expect(daemon.spawnCalls).toHaveLength(1)
    expect(await pool.closeAll()).toBe(false)

    // Even if daemon clears the relay without emitting relayExit, sweep settles gate/selection/folder.
    daemon.relays.delete('r-1')
    const pool2 = new AcpSharedServerPool({ relayOwnership: true })
    const recoveredLease = await pool2.open(openInput(dataDirectory, home, { launchGate: gate }))
    expect(recoveredLease.leaseId).toBeTruthy()
    const tempFolder = daemon.spawnCalls[0]!.env.TMPDIR!
    expect(await exists(tempFolder)).toBe(false)
    daemon.closeProvesExit = true
    await pool2.closeAll()
    await gate.run(
      async () => {},
      async () => {
        accountChangeStarted = true
      }
    )
    expect(accountChangeStarted).toBe(true)
  })

  it('Finding 3B & 3C: fences same credential store across login revisions while allowing locally owned draining siblings', async () => {
    const dataDirectory = await makeTempDir('orca-relay-f3bc-')
    const home = await makeTempDir('orca-relay-f3bc-home-')
    expect(
      acpCredentialStoreKey(
        { command: 'agy', args: ['--gemini-dir', 'C:\\Users\\Test\\.gemini\\'], cwd: 'C:\\other' },
        undefined,
        'win32'
      )
    ).toBe('c:\\users\\test\\.gemini')

    // 3C: draining locally owned sibling does NOT block valid same-key open; old and new leases stay distinct.
    const daemon = createFakeRelayDaemon()
    installRoute([daemon.client])
    const pool = new AcpSharedServerPool({ relayOwnership: true })
    const leaseA = await pool.open(openInput(dataDirectory, home, { sessionId: 'chat-a' }))
    pool.retireMatching(() => true, 'all')
    const leaseB = await pool.open(openInput(dataDirectory, home, { sessionId: 'chat-b' }))

    expect(daemon.spawnCalls).toHaveLength(2)
    expect(leaseA.leaseId).toBeTruthy()
    expect(leaseB.leaseId).toBeTruthy()
    expect(leaseA.leaseId).not.toBe(leaseB.leaseId)
    expect(daemon.spawnCalls[0]!.env.TMPDIR).not.toBe(daemon.spawnCalls[1]!.env.TMPDIR)
    await pool.closeAll()
    expect(await exists(daemon.spawnCalls[0]!.env.TMPDIR!)).toBe(false)
    expect(await exists(daemon.spawnCalls[1]!.env.TMPDIR!)).toBe(false)

    // 3B: unanswered attempt on loginRevision 1 fences loginRevision 2 on the same credential store.
    const timeoutDaemon = createFakeRelayDaemon({ spawnMode: 'timeout', watermarkMs: 10_000 })
    installRoute([timeoutDaemon.client])
    const pool2 = new AcpSharedServerPool({ relayOwnership: true })
    await expect(
      pool2.open(openInput(dataDirectory, home, { loginRevision: 1 }))
    ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)

    const okDaemon = createFakeRelayDaemon({
      instance: 'daemon-inst-1',
      watermarkMs: 15_000 // Still before spawnDeadlineAtMs (40_000)
    })
    installRoute([okDaemon.client])
    await expect(
      pool2.open(openInput(dataDirectory, home, { loginRevision: 2 }))
    ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
    expect(okDaemon.spawnCalls).toHaveLength(0)

    // Once watermark passes deadline with no outstanding relay, revision 2 sweeps and succeeds.
    okDaemon.watermarkMs = 50_000
    const leaseRev2 = await pool2.open(openInput(dataDirectory, home, { loginRevision: 2 }))
    expect(leaseRev2.leaseId).toBeTruthy()
    await pool2.closeAll()
  })

  it('Finding 4: protects Antigravity attempt from mixed-provider acting inventory before first attach and during transient reconnect, then releases claim on exit', async () => {
    const dataDirectory = await makeTempDir('orca-relay-f4-')
    const home = await makeTempDir('orca-relay-f4-home-')
    const attachReached = Promise.withResolvers<void>()
    const releaseAttach = Promise.withResolvers<void>()
    let attachCount = 0
    const daemon = createFakeRelayDaemon({
      onBeforeAttachReply: async () => {
        attachCount += 1
        if (attachCount === 1) {
          attachReached.resolve()
          await releaseAttach.promise
        }
      }
    })
    installRoute([daemon.client])

    const pool = new AcpSharedServerPool({ relayOwnership: true })
    const opening = pool.open(openInput(dataDirectory, home, { sessionId: 'chat-1' }))
    await attachReached.promise

    const agyChatKey = daemon.spawnCalls[0]!.chatKey
    expect(providerRelayLaunchClaimed(agyChatKey)).toBe(true)

    // Acting mixed-provider inventory (e.g. Codex/Claude) while Antigravity is paused before first attach.
    await listProviderRelayInstance(daemon.client, 'daemon-inst-1', true, false)
    expect(daemon.closeCalls).toEqual([])

    releaseAttach.resolve()
    const lease = await opening

    // Simulate transient disconnect + reconnect where relay appears detached on daemon.
    daemon.disconnect(false)
    daemon.reconnect()
    await listProviderRelayInstance(daemon.client, 'daemon-inst-1', true, false)
    expect(daemon.closeCalls).toEqual([])
    expect(providerRelayLaunchClaimed(agyChatKey)).toBe(true)

    // End the server -> claim is released, and a stale detached relay becomes eligible for orphan close.
    await pool.closeAll()
    expect(lease.exited).toBe(true)
    expect(providerRelayLaunchClaimed(agyChatKey)).toBe(false)

    daemon.relays.set(
      'r-stale',
      fakeRelayInfo(
        'r-stale',
        acpSharedRelayChatKeyForAttempt('antigravity', 'stale-attempt'),
        acpSharedRelayAgent('antigravity'),
        9999,
        1_000
      )
    )
    await listProviderRelayInstance(daemon.client, 'daemon-inst-1', true, false)
    expect(daemon.closeCalls).toContain('r-stale')
  })

  it('Finding 5: uses targeted per-relay close proof (no full daemon list), recovers missed exit events, sweeps 100 and 1,000 attempts in <= D full lists past blocked prefix, and releases gate/account registries', async () => {
    const dataDirectory = await makeTempDir('orca-relay-f5-')
    const home = await makeTempDir('orca-relay-f5-home-')

    // 5A: individual close + missed exit event uses ONLY relayClose, ZERO relayList calls.
    const daemon = createFakeRelayDaemon({ omitExitEvent: true })
    installRoute([daemon.client])
    const pool = new AcpSharedServerPool({ relayOwnership: true })
    const lease = await pool.open(openInput(dataDirectory, home))
    daemon.listCalls.length = 0

    await pool.closeAll()
    expect(lease.exited).toBe(true)
    expect(daemon.listCalls).toHaveLength(0)

    // 5B: repeated abandon/recover cycles return both AcpLaunchGate and AgyAccountSelection to baseline.
    const selection = new AgyAccountSelection()
    selection.note({
      selectedAccountId: 'acct-1',
      accounts: [
        { id: 'acct-1', email: null },
        { id: 'acct-2', email: null }
      ]
    })
    const gate = new AcpLaunchGate('Antigravity', selection.started)
    let oldLoginsGoneCount = 0
    selection.onOldLoginsGone(() => {
      oldLoginsGoneCount += 1
    })
    for (let i = 0; i < 12; i += 1) {
      const cyclePool = new AcpSharedServerPool({ relayOwnership: true })
      installRoute([
        createFakeRelayDaemon({
          instance: `cycle-d-${i}`,
          watermarkMs: 10_000,
          spawnMode: 'timeout'
        }).client
      ])
      await expect(
        cyclePool.open(openInput(dataDirectory, home, { launchGate: gate }))
      ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
      installRoute([
        createFakeRelayDaemon({ instance: `cycle-d-${i}`, watermarkMs: 60_000 }).client
      ])
      expect(
        (await cyclePool.open(openInput(dataDirectory, home, { launchGate: gate }))).leaseId
      ).toBeTruthy()
      await cyclePool.closeAll()
    }
    selection.note({
      selectedAccountId: 'acct-2',
      accounts: [
        { id: 'acct-1', email: null },
        { id: 'acct-2', email: null }
      ]
    })
    selection.track('acct-1')()
    expect(oldLoginsGoneCount).toBe(1)
    await expect(
      gate.run(
        async () => {},
        async () => 'ok'
      )
    ).resolves.toBe('ok')

    // 5C: 100 and 1,000 attempts over D=3 starts (including failed listing + old-capability refusal + blocked prefix).
    const bucketDaemons = [
      { instance: 'd-a', pid: 1001, startedAtMs: 123_456 },
      { instance: 'd-b', pid: 1002, startedAtMs: 123_456 },
      { instance: 'd-c', pid: 1003, startedAtMs: 123_456 },
      { instance: 'd-d', pid: 1004, startedAtMs: 123_456 }
    ] as const
    for (const total of [100, 1_000]) {
      const root = await acpKeptTempRoot(
        await makeTempDir(`orca-sweep-${total}-`),
        'antigravity',
        'pool'
      )
      await mkdir(root, { recursive: true })
      const healthyA = createFakeRelayDaemon({ instance: 'd-a', pid: 1001, watermarkMs: 50_000 })
      const healthyB = createFakeRelayDaemon({ instance: 'd-b', pid: 1002, watermarkMs: 50_000 })
      const legacyC = createFakeRelayDaemon({
        instance: 'd-c',
        pid: 1003,
        watermarkMs: 50_000,
        legacyNoFence: true
      })
      const failingD = createFakeRelayDaemon({
        instance: 'd-d',
        pid: 1004,
        watermarkMs: 50_000,
        failList: true
      })
      const prefixBlocked = 70
      for (let i = 0; i < prefixBlocked; i += 1) {
        const dir = join(root, `run-000-unknown-${String(i).padStart(4, '0')}`)
        await mkdir(dir)
        await writeFile(join(dir, ACP_KEPT_TEMP_OWNER_FILE), '{corrupt')
      }
      let expectedRemovable = 0
      for (let i = 0; i < total - prefixBlocked; i += 1) {
        const dir = join(root, `run-100-item-${String(i).padStart(4, '0')}`)
        await mkdir(dir)
        const bucket = i % 4
        if (bucket < 2) {
          expectedRemovable += 1
        }
        const owner: AcpKeptTempOwner = {
          version: 1,
          attemptId: `att-${total}-${i}`,
          agent: 'antigravity',
          createdAtMs: 1_000,
          spawnDeadlineAtMs: 40_000,
          daemon: bucketDaemons[bucket]!
        }
        await writeFile(join(dir, ACP_KEPT_TEMP_OWNER_FILE), JSON.stringify(owner))
      }
      const totals = { scanned: 0, removed: 0, preserved: 0 }
      for await (const batch of sweepAcpKeptTempRoot(root, {
        listClients: async () => [healthyA.client, healthyB.client, legacyC.client, failingD.client]
      })) {
        totals.scanned += batch.scanned
        totals.removed += batch.removed
        totals.preserved += batch.preserved
      }
      expect(totals).toEqual({
        scanned: total,
        removed: expectedRemovable,
        preserved: total - expectedRemovable
      })
      expect([healthyA, healthyB, legacyC, failingD].map((d) => d.listCalls.length)).toEqual([
        1, 1, 1, 1
      ])
      expect((await readdir(root)).length).toBe(total - expectedRemovable)
    }
  })

  it('recovers cleanly when the relayed helper process dies mid-operation and fences PROVIDER_RELAY_SPAWN_UNPROVEN until proven close', async () => {
    const dataDirectory = await makeTempDir('orca-relay-death-')
    const home = await makeTempDir('orca-relay-death-home-')

    // Helper process dies mid-operation -> lease observes exit, folder cleans up, next open recovers.
    const daemon = createFakeRelayDaemon()
    installRoute([daemon.client])
    const pool = new AcpSharedServerPool({ relayOwnership: true })
    const exited = Promise.withResolvers<void>()
    const lease1 = await pool.open(
      openInput(dataDirectory, home, {
        options: {
          clientInfo: { name: 'orca-test', version: '1.0.0' },
          clientCapabilities: {},
          onClose: () => {},
          onExit: () => exited.resolve()
        }
      })
    )
    const folder1 = daemon.spawnCalls[0]!.env.TMPDIR!
    daemon.emitExit('r-1', 137)
    await exited.promise
    expect(lease1.exited).toBe(true)
    await vi.waitFor(async () => expect(await exists(folder1)).toBe(false))

    const lease2 = await pool.open(openInput(dataDirectory, home))
    expect(lease2.leaseId).toBeTruthy()
    expect(lease2.leaseId).not.toBe(lease1.leaseId)
    await pool.closeAll()

    // PROVIDER_RELAY_SPAWN_UNPROVEN keeps folder fenced until close succeeds.
    const unprovenDaemon = createFakeRelayDaemon({ spawnMode: 'unproven', closeProvesExit: false })
    installRoute([unprovenDaemon.client])
    const gate = new AcpLaunchGate('Antigravity')
    const pool2 = new AcpSharedServerPool({ relayOwnership: true })
    await expect(
      pool2.open(openInput(dataDirectory, home, { launchGate: gate }))
    ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
    const unprovenFolder = unprovenDaemon.spawnCalls[0]!.env.TMPDIR!
    expect(await exists(unprovenFolder)).toBe(true)
    expect(
      parseAcpKeptTempOwner(await readFile(join(unprovenFolder, ACP_KEPT_TEMP_OWNER_FILE), 'utf8'))
        ?.relayId
    ).toBe('r-1')
    const runGate = () =>
      gate.run(
        async () => {},
        async () => {}
      )
    await expect(runGate()).rejects.toThrow('Antigravity could not be stopped on this host')
    expect(await pool2.closeAll()).toBe(false)
    unprovenDaemon.closeProvesExit = true
    expect(await pool2.closeAll()).toBe(true)
    expect(await exists(unprovenFolder)).toBe(false)
    await runGate()
  })

  it('guards front pins on aborted opens, rechecks held roots before spawn, and keeps concurrent exit verdicts on close', async () => {
    const dataDirectory = await makeTempDir('orca-relay-review-fixes-')
    const home = await makeTempDir('orca-relay-review-home-')

    // 1. Aborted open must not consume a front pin meant for a live launch with the same spawn token.
    const pinDaemon = createFakeRelayDaemon()
    installRoute([pinDaemon.client])
    const pinPool = new AcpSharedServerPool({ relayOwnership: true })
    pinProviderRelayFront({ chatKey: 'chat-aborted-pin', spawnToken: 'tok-pin-1' }, 'daemon-inst-1')
    const pinnedLaunch = {
      command: '/usr/bin/agy',
      args: ['acp'],
      cwd: home,
      env: { HOME: home, [ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV]: 'tok-pin-1' }
    }
    const pinned = { sessionId: 'chat-aborted-pin', launch: pinnedLaunch }
    await expect(
      pinPool.open(openInput(dataDirectory, home, { ...pinned, signal: AbortSignal.abort() }))
    ).rejects.toBeInstanceOf(AcpConnectionClosedError)
    await expect(pinPool.open(openInput(dataDirectory, home, pinned))).rejects.toBeInstanceOf(
      ProviderRelayFrontMovedError
    )
    expect(pinDaemon.spawnCalls).toHaveLength(0)

    // 2. Sibling entering heldFolders while another start awaits reservation must block the new spawn.
    const [reserveStarted, releaseReserve] = [
      Promise.withResolvers<void>(),
      Promise.withResolvers<void>()
    ]
    let reserveProbes = 0
    const raceDaemon = createFakeRelayDaemon({
      closeProvesExit: false,
      onBeforeListReply: async (call) => {
        if (call.relayIds?.length === 0 && ++reserveProbes === 2) {
          reserveStarted.resolve()
          await releaseReserve.promise
        }
      }
    })
    installRoute([raceDaemon.client])
    const raceDataDir = await makeTempDir('orca-relay-race-')
    const raceHome = await makeTempDir('orca-relay-race-home-')
    const racePool = new AcpSharedServerPool({ relayOwnership: true })
    const lease1 = await racePool.open(
      openInput(raceDataDir, raceHome, { sessionId: 'chat-r1', loginRevision: 1 })
    )
    const root = dirname(raceDaemon.spawnCalls[0]!.env.TMPDIR!)
    const secondOpen = racePool.open(
      openInput(raceDataDir, raceHome, { sessionId: 'chat-r2', loginRevision: 2 })
    )
    await reserveStarted.promise
    racePool.retireMatching(() => true, 'all')
    lease1.release()
    await vi.waitFor(() => expect(acpKeptTempRootHasHeld(root)).toBe(true))
    releaseReserve.resolve()
    await expect(secondOpen).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
    expect(raceDaemon.spawnCalls).toHaveLength(1)
    expect(await readdir(root)).toHaveLength(1)
    raceDaemon.closeProvesExit = true
    await racePool.closeAll()

    // 3. Concurrent natural exit settling observed during a failing close() returns exited verdict.
    const [closeEntered, releaseClose] = [
      Promise.withResolvers<void>(),
      Promise.withResolvers<void>()
    ]
    const closeRaceDaemon = createFakeRelayDaemon({
      closeProvesExit: false,
      onBeforeCloseReply: async () => {
        closeEntered.resolve()
        await releaseClose.promise
      }
    })
    installRoute([closeRaceDaemon.client])
    const closeHome = await makeTempDir('orca-relay-close-race-home-')
    const launched = await launchRelayedSharedServerProcess({
      launch: { command: '/usr/bin/agy', args: ['acp'], cwd: closeHome, env: { HOME: closeHome } },
      dataDirectory: await makeTempDir('orca-relay-close-race-'),
      agent: 'antigravity',
      credentialStoreKey: closeHome,
      isCanceled: () => false
    })
    expect(launched.kind).toBe('relayed')
    if (launched.kind === 'relayed') {
      const closing = launched.managed.close()
      await closeEntered.promise
      closeRaceDaemon.emitExit('r-1', 0)
      await vi.waitFor(() => expect(launched.managed.rootVerdict).toBe('exited'))
      closeRaceDaemon.failList = true
      releaseClose.resolve()
      expect(await closing).toEqual({ root: 'exited', tree: 'exited' })
      expect(launched.managed.lastCloseResult).toEqual({ root: 'exited', tree: 'exited' })
    }
  })
})
