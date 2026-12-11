import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type { ManagedProviderProcess } from '../provider-process/managed-provider-process'
import type { ProviderProcessCloseResult } from '../provider-process/provider-process-close'
import { ProviderRelayHost } from '../daemon/provider-relay/provider-relay-host'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import {
  KeptProviderRelayEndedError,
  KeptProviderRelayUnreachableError,
  forgetProviderRelayRunVerdict,
  installProviderRelayRoute,
  installProviderRelayRunGate,
  launchRelayedProviderProcess,
  providerRelayRunLiveness,
  registerReattachableProviderRelayAgent,
  withProviderRelayRebind,
  type ProviderRelayRunRecord
} from './app-provider-relays'
import {
  beginProviderRelayRunAsk,
  forgetKeptProviderRelay,
  forgetListedProviderRelayChat,
  keptProviderRelay,
  keptProviderRelaySpawnToken,
  keptRunningProviderRelayPid,
  noteProviderRelayRunVerdict,
  placeKeptProviderRelay,
  providerRelayKeptFromLastRun
} from './provider-relay-launch-inventory'
import { checkAcpLaunchVersion, takeAcpKeptVersionSkip } from '../acp/launch/acp-launch-version'
import { providerRelayChannel } from './provider-relay-channel'
import { settleEndedKeptProviderRelay } from './provider-relay-ended-settlement'
import { RelayedProviderExitCleanup } from './relayed-provider-exit'

const tempDirs: string[] = []
const chatKeys: string[] = []
const hosts: ProviderRelayHost[] = []
const INSTANCE = 'daemon-start-56535'

function fakeManagedProcess(
  nextCloseResult: () => ProviderProcessCloseResult,
  options?: { keepStdoutOpenOnExit?: boolean; onCreated?: (stdout: PassThrough) => void }
): ManagedProviderProcess {
  const child = Object.assign(new EventEmitter(), {
    pid: 42_535,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    ready: Promise.resolve()
  })
  options?.onCreated?.(child.stdout)
  const exitListeners: ((exit: {
    code: number | null
    signal: NodeJS.Signals | null
    processless: boolean
  }) => void)[] = []
  let exited = false
  let lastCloseResult: ProviderProcessCloseResult | null = null
  let exitStatus: {
    code: number | null
    signal: NodeJS.Signals | null
    processless: boolean
  } | null = null
  const exitDeferred = Promise.withResolvers<void>()
  const managed = {
    child,
    supervised: false,
    processless: false,
    get rootVerdict() {
      return exited ? 'exited' : 'live'
    },
    get rootExitObserved() {
      return exited
    },
    get lastCloseResult() {
      return lastCloseResult
    },
    get exitStatus() {
      return exitStatus
    },
    exitPromise: exitDeferred.promise,
    executableMissing: false,
    spawnAbsence: null,
    stderrTail: () => '',
    onExit: (
      listener: (exit: {
        code: number | null
        signal: NodeJS.Signals | null
        processless: boolean
      }) => void
    ) => {
      if (exitStatus) {
        listener(exitStatus)
      } else {
        exitListeners.push(listener)
      }
    },
    terminateTree: async () => ({ root: 'exited', tree: 'exited' }),
    close: async () => {
      const result = nextCloseResult()
      lastCloseResult = result
      if (result.root === 'exited' && !exited) {
        exited = true
        exitStatus = { code: 0, signal: null, processless: false }
        if (!options?.keepStdoutOpenOnExit) {
          child.stdout.end()
        }
        child.stderr.end()
        for (const listener of exitListeners) {
          listener(exitStatus)
        }
        exitDeferred.resolve()
      }
      return result
    },
    closeWriter: async () => nextCloseResult()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ProviderRelay uses only these ManagedProviderProcess members.
  return managed as unknown as ManagedProviderProcess
}

function createHostDaemonClient(host: ProviderRelayHost, clientId = 'client-1') {
  const eventListeners = new Set<(raw: unknown) => void>()
  const stream = new PassThrough()
  let buffer = ''
  stream.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      if (!line) {
        continue
      }
      const parsed: unknown = JSON.parse(line)
      for (const listener of eventListeners) {
        listener(parsed)
      }
    }
  })
  const calls: string[] = []
  const listPayloads: (Record<string, unknown> | undefined)[] = []
  let activeInstance = INSTANCE
  let omitCloseFlag = false
  let advertiseClosesFinished = true
  const raw = {
    connectedListeners: new Set<() => void>(),
    isConnected: () => true,
    ensureConnected: async () => {},
    ensureConnectedWithin: async () => {},
    getAuthenticatedConnectionGeneration: () => 1,
    getDaemonIdentity: () => ({
      providerRelay: true,
      providerRelayKeep: true,
      pid: process.pid,
      startedAtMs: 1,
      launchNonce: activeInstance
    }),
    onEvent: (listener: (raw: unknown) => void) => {
      eventListeners.add(listener)
      return () => eventListeners.delete(listener)
    },
    onConnectionClosed: () => () => {},
    onDisconnected: () => () => {},
    request: async (type: string, payload?: Record<string, unknown>) => {
      calls.push(type)
      switch (type) {
        case 'relaySpawn': {
          const spawned = await host.spawn(
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes valid ProviderRelaySpawnSpec.
            payload?.spec as never,
            payload?.chatKey,
            payload?.policy,
            payload?.agent,
            payload?.keep
          )
          return 'relayId' in spawned ? { ...spawned, daemonInstance: activeInstance } : spawned
        }
        case 'relayAttach':
          return host.attach(
            clientId,
            { socket: stream },
            payload?.relayId,
            payload?.fromSeq,
            payload?.policy,
            payload?.kept
          )
        case 'relayAck':
          return host.ack(clientId, payload?.relayId, payload?.seq, payload?.keepFrom, payload)
        case 'relayAcks': {
          const acks = Array.isArray(payload?.acks) ? payload.acks : []
          return {
            results: acks.map((ack: Record<string, unknown>) =>
              host.ack(clientId, ack.relayId, ack.seq, ack.keepFrom, ack)
            )
          }
        }
        case 'relayClose': {
          const closed = await host.close(payload?.relayId, payload?.grace)
          return omitCloseFlag ? {} : { closed }
        }
        case 'relayDetach':
          await host.detach(clientId, payload?.relayId, payload?.policy)
          return {}
        case 'relayList': {
          listPayloads.push(payload)
          const listed = host.list(
            Array.isArray(payload?.relayIds) ? payload.relayIds : undefined,
            payload?.chatKeys
          )
          return {
            ...listed,
            relays: advertiseClosesFinished
              ? listed.relays
              : listed.relays.map(({ outputEnded: _o, exitDelivered: _e, ...legacy }) => legacy),
            daemonInstance: activeInstance,
            ...(advertiseClosesFinished ? { closesFinishedRelays: true as const } : {})
          }
        }
        default:
          return {}
      }
    }
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test implements the DaemonClient surface used by ProviderRelayChannel.
    client: raw as unknown as DaemonClient,
    calls,
    listPayloads,
    setInstance: (next: string) => {
      activeInstance = next
    },
    setOmitCloseFlag: (omit: boolean) => {
      omitCloseFlag = omit
    },
    setAdvertiseClosesFinished: (advertise: boolean) => {
      advertiseClosesFinished = advertise
    }
  }
}

async function createTestHost(options: {
  prefix: string
  closeResults?: ProviderProcessCloseResult[]
  clientId?: string
  keepStdoutOpenOnExit?: boolean
  onCreated?: (stdout: PassThrough) => void
}) {
  const dir = await mkdtemp(join(tmpdir(), options.prefix))
  tempDirs.push(dir)
  const queue = [...(options.closeResults ?? [{ root: 'exited', tree: 'exited' }])]
  const host = new ProviderRelayHost({
    runtimeDir: dir,
    appVersion: '1.4.288',
    entryPath: null,
    platform: 'linux',
    daemonInstance: INSTANCE,
    acceptsWork: () => true,
    onLiveCountChanged: () => {},
    log: () => {},
    prepareDirectory: async () => ({
      directory: dir,
      spawn: () =>
        fakeManagedProcess(() => queue.shift() ?? { root: 'exited', tree: 'exited' }, {
          keepStdoutOpenOnExit: options.keepStdoutOpenOnExit,
          onCreated: options.onCreated
        }),
      reaper: () => ({
        capture: async () => {},
        reap: async () => 'exited',
        treeVerdict: 'exited',
        forcedReapAttempted: false
      })
    })
  })
  hosts.push(host)
  const daemon = createHostDaemonClient(host, options.clientId)
  installProviderRelayRoute({
    appVersion: '1.4.288',
    idleStopMs: () => null,
    current: async () => daemon.client,
    all: async () => [daemon.client]
  })
  return { dir, host, ...daemon }
}

function relayedRecord(
  chatKey: string,
  relayId: string,
  provider = 'claude',
  spawnToken = 'tok-1'
): ProviderRelayRunRecord {
  return {
    sessionId: chatKey,
    provider,
    location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
    lastRunPlacement: {
      fence: 1,
      kind: 'relayed',
      relayId,
      daemon: { instance: INSTANCE, pid: process.pid, startedAtMs: 1 },
      agent: {
        hostId: LOCAL_EXECUTION_HOST_ID,
        pid: 42_535,
        processStartTimeMs: 1,
        spawnToken
      }
    }
  }
}

async function spawnTestRelay(
  host: ProviderRelayHost,
  dir: string,
  chatKey: string,
  agent = 'claude-code'
): Promise<string> {
  const spawned = await host.spawn(
    {
      command: `/usr/bin/${agent}`,
      args: [],
      cwd: dir,
      env: {},
      ownerExecutable: '/usr/local/bin/orca-provider-exec'
    },
    chatKey,
    undefined,
    agent
  )
  if (!('relayId' in spawned)) {
    throw new Error('expected relayId')
  }
  return spawned.relayId
}

const turns = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

afterEach(async () => {
  installProviderRelayRunGate(null)
  installProviderRelayRoute(null)
  await Promise.all(hosts.splice(0).map((host) => host.dispose()))
  for (const key of chatKeys.splice(0)) {
    forgetListedProviderRelayChat(key)
    forgetProviderRelayRunVerdict(key)
  }
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('ended kept-relay settlement across unproven close and recovery', () => {
  it('treats an exited relay with unproven tree close as gone, never attaches to it, and retries close in the background', async () => {
    registerReattachableProviderRelayAgent('claude-code', { provider: 'claude' })
    const chatKey = `chat-56535-${Date.now()}`
    chatKeys.push(chatKey)
    const { dir, host, calls } = await createTestHost({
      prefix: 'orca-relay-56535-',
      closeResults: [
        { root: 'exited', tree: 'live' },
        { root: 'exited', tree: 'live' },
        { root: 'exited', tree: 'live' },
        { root: 'exited', tree: 'exited' }
      ]
    })
    const relayId = await spawnTestRelay(host, dir, chatKey)
    const record = relayedRecord(chatKey, relayId)
    installProviderRelayRunGate((key) =>
      key === chatKey ? providerRelayRunLiveness(record, { fresh: true }) : Promise.resolve('gone')
    )

    const initial = await launchRelayedProviderProcess(
      { command: '/usr/bin/claude', args: [], cwd: dir },
      { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'reattach' }
    )
    expect(initial).not.toBeNull()
    await initial!.managed.close()
    await turns()

    // Exit must detach the retained relay so our own dead attachment does not look like another app.
    const afterStop = host.list([relayId]).relays
    expect(afterStop).toHaveLength(1)
    expect(afterStop[0].exit).not.toBeNull()
    expect(afterStop[0].treeCloseUnproven).toBe(true)
    expect(afterStop[0].attached).toBe(false)

    const tryReattach = () =>
      launchRelayedProviderProcess(
        { command: '/usr/bin/claude', args: [], cwd: dir },
        { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'reattach' }
      )

    // Exited relay with unproven tree close settles as gone without attaching and retries close in the background.
    calls.length = 0
    await expect(tryReattach()).resolves.toBeNull()
    await turns()
    expect(calls).not.toContain('relayAttach')
    expect(calls).toContain('relayClose')
    expect(calls.filter((call) => call === 'relayList')).toHaveLength(1)
    expect(keptRunningProviderRelayPid(chatKey)).toBeNull()
    expect(keptProviderRelaySpawnToken(chatKey)).toBeNull()

    // Launch rebind sees the exited relay as ended rather than unreachable.
    calls.length = 0
    await expect(withProviderRelayRebind(chatKey, tryReattach)).rejects.toBeInstanceOf(
      KeptProviderRelayEndedError
    )
    await turns()
    expect(calls).not.toContain('relayAttach')
    expect(calls).toContain('relayClose')
    expect(calls.filter((call) => call === 'relayList')).toHaveLength(1)
    expect(host.list([relayId]).relays[0]?.attached).toBe(false)

    // A later retried close that proves tree exit removes the relay from the daemon.
    calls.length = 0
    await expect(tryReattach()).resolves.toBeNull()
    await vi.waitFor(() => expect(host.list([relayId]).relays).toHaveLength(0))
    expect(calls).not.toContain('relayAttach')
    expect(calls).toContain('relayClose')
    expect(calls.filter((call) => call === 'relayList')).toHaveLength(1)
    expect(keptRunningProviderRelayPid(chatKey)).toBeNull()
  })

  it('still refuses a live relay held by another client without closing or attaching', async () => {
    registerReattachableProviderRelayAgent('claude-code', { provider: 'claude' })
    const chatKey = `chat-live-other-${Date.now()}`
    chatKeys.push(chatKey)
    const { dir, host, calls } = await createTestHost({
      prefix: 'orca-relay-live-other-',
      clientId: 'this-app'
    })
    const relayId = await spawnTestRelay(host, dir, chatKey)
    await host.attach('other-app', { socket: new PassThrough() }, relayId, 0)

    const record = relayedRecord(chatKey, relayId, 'claude', 'tok-live')
    installProviderRelayRunGate((key) =>
      key === chatKey ? providerRelayRunLiveness(record, { fresh: true }) : Promise.resolve('gone')
    )

    await expect(
      launchRelayedProviderProcess(
        { command: '/usr/bin/claude', args: [], cwd: dir },
        { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'reattach' }
      )
    ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
    expect(calls).not.toContain('relayClose')
    expect(calls).not.toContain('relayAttach')
  })

  it('settles an exited unproven relay left attached by an older client during launch rebind once close succeeds', async () => {
    registerReattachableProviderRelayAgent('claude-code', { provider: 'claude' })
    const chatKey = `chat-stale-attached-${Date.now()}`
    chatKeys.push(chatKey)
    const { dir, host, calls } = await createTestHost({
      prefix: 'orca-relay-stale-attached-',
      clientId: 'new-app',
      closeResults: [
        { root: 'exited', tree: 'live' },
        { root: 'exited', tree: 'exited' }
      ]
    })
    const relayId = await spawnTestRelay(host, dir, chatKey)
    await host.attach('older-client', { socket: new PassThrough() }, relayId, 0)
    await expect(host.close(relayId, undefined)).resolves.toBe(false)
    expect(host.list([relayId]).relays[0]).toMatchObject({
      attached: true,
      treeCloseUnproven: true
    })

    const record = relayedRecord(chatKey, relayId, 'claude', 'tok-stale')
    installProviderRelayRunGate((key) =>
      key === chatKey ? providerRelayRunLiveness(record, { fresh: true }) : Promise.resolve('gone')
    )

    await expect(
      withProviderRelayRebind(chatKey, () =>
        launchRelayedProviderProcess(
          { command: '/usr/bin/claude', args: [], cwd: dir },
          { chatKey, markers: { agent: 'claude-code', markers: [] }, only: 'reattach' }
        )
      )
    ).rejects.toBeInstanceOf(KeptProviderRelayEndedError)
    expect(calls).not.toContain('relayAttach')
    expect(calls).toContain('relayClose')
    expect(await providerRelayRunLiveness(record, { fresh: true })).toBe('gone')
    await vi.waitFor(() => expect(host.list([relayId]).relays).toHaveLength(0))
  })

  it('settles in O(1) without full relayList across 100 relays and rejects a switched daemon start', async () => {
    registerReattachableProviderRelayAgent('claude-code', { provider: 'claude' })
    const chatKey = `chat-o1-settle-${Date.now()}`
    chatKeys.push(chatKey)
    const { dir, host, client, calls, listPayloads, setInstance, setOmitCloseFlag } =
      await createTestHost({
        prefix: 'orca-relay-o1-settle-',
        closeResults: [
          { root: 'exited', tree: 'live' },
          { root: 'exited', tree: 'live' },
          { root: 'exited', tree: 'live' },
          { root: 'exited', tree: 'exited' }
        ]
      })
    const channel = providerRelayChannel(client)
    const targetId = await spawnTestRelay(host, dir, chatKey)
    for (let i = 0; i < 100; i++) {
      await spawnTestRelay(host, dir, `${chatKey}-other-${i}`)
    }
    await expect(host.close(targetId, undefined)).resolves.toBe(false)
    const info = host.list([targetId]).relays[0]
    expect(info.treeCloseUnproven).toBe(true)
    const relay = { channel, info, daemonInstance: INSTANCE }

    // Same daemon returning { closed: false } on an exited relay settles as gone in O(1) with 0 relayList calls.
    calls.length = 0
    listPayloads.length = 0
    await expect(
      settleEndedKeptProviderRelay(chatKey, relay, { connected: true })
    ).resolves.toBeNull()
    expect(calls).toEqual(['relayClose'])
    expect(listPayloads).toHaveLength(0)

    // Older daemon returning {} with endedSince falls back to single-relay filtered list, never listing the 100 others.
    setOmitCloseFlag(true)
    calls.length = 0
    listPayloads.length = 0
    await expect(
      settleEndedKeptProviderRelay(chatKey, relay, { connected: true, endedSince: true })
    ).resolves.toBeNull()
    expect(calls).toEqual(['relayClose', 'relayList'])
    expect(listPayloads).toEqual([{ relayIds: [targetId] }])
    setOmitCloseFlag(false)

    // A channel reconnected to another daemon start must NOT trust it when verification is needed, and falls back to the run gate.
    setInstance('daemon-start-different')
    let gateCalls = 0
    installProviderRelayRunGate(async () => {
      gateCalls += 1
      return 'unknown'
    })
    calls.length = 0
    await expect(
      settleEndedKeptProviderRelay(chatKey, relay, { connected: true, endedSince: true })
    ).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
    expect(calls).toEqual([])
    expect(gateCalls).toBe(1)

    // Back on the original daemon start, { closed: true } settles in O(1) with 0 relayList calls.
    setInstance(INSTANCE)
    calls.length = 0
    listPayloads.length = 0
    await expect(
      settleEndedKeptProviderRelay(chatKey, relay, { connected: true })
    ).resolves.toBeNull()
    expect(calls).toEqual(['relayClose'])
    expect(listPayloads).toHaveLength(0)
  })

  it('matches forgetKeptProviderRelay by relayId across refreshes and chains overlapping exit closes', async () => {
    const chatKey = `chat-refresh-race-${Date.now()}`
    chatKeys.push(chatKey)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only identity is read by inventory map.
    const channel = providerRelayChannel({} as DaemonClient)
    const baseInfo = {
      relayId: 'relay-race-1',
      chatKey,
      agent: 'claude-code',
      pid: 1234,
      spawnedAtMs: 1,
      cwd: '/tmp',
      attached: false,
      nextSeq: 1,
      ackedSeq: 0,
      pendingCount: 0,
      exit: null
    }
    const relayV1 = { channel, info: { ...baseInfo, nextSeq: 1 }, daemonInstance: INSTANCE }
    const relayV2 = { channel, info: { ...baseInfo, nextSeq: 5 }, daemonInstance: INSTANCE }

    const ask1 = beginProviderRelayRunAsk(chatKey)
    const ask2 = beginProviderRelayRunAsk(chatKey)
    await placeKeptProviderRelay(chatKey, relayV2, ask2)
    await placeKeptProviderRelay(chatKey, relayV1, ask1)
    noteProviderRelayRunVerdict(chatKey, ask2, 'kept')
    noteProviderRelayRunVerdict(chatKey, ask1, 'kept')
    expect(keptProviderRelay(chatKey)?.info.nextSeq).toBe(5)

    forgetKeptProviderRelay(chatKey, relayV1)
    expect(keptProviderRelay(chatKey)).toBeUndefined()

    const firstClose = Promise.withResolvers<{ closed: boolean }>()
    const secondClose = Promise.withResolvers<{ closed: boolean }>()
    let closeCount = 0
    let detachCount = 0
    let rebound = false
    const mockChannel = {
      isBound: () => rebound,
      close: () => (++closeCount === 1 ? firstClose.promise : secondClose.promise),
      detach: async () => {
        detachCount += 1
      }
    }
    const cleanup = new RelayedProviderExitCleanup(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RelayedProviderExitCleanup uses only close, detach, and isBound.
      mockChannel as unknown as typeof channel,
      'relay-overlap'
    )
    void cleanup.close()
    void cleanup.close('brief')
    const detachPromise = cleanup.detachIfRetained()
    secondClose.resolve({ closed: false })
    await turns()
    expect(detachCount).toBe(0)
    firstClose.resolve({ closed: true })
    await detachPromise
    expect(detachCount).toBe(0)

    // If a newer attachment binds the relay while close is pending, stale exit cleanup must not detach it.
    const thirdClose = Promise.withResolvers<{ closed: boolean }>()
    const staleChannel = {
      isBound: () => rebound,
      close: () => thirdClose.promise,
      detach: async () => {
        detachCount += 1
      }
    }
    const staleCleanup = new RelayedProviderExitCleanup(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RelayedProviderExitCleanup uses only close, detach, and isBound.
      staleChannel as unknown as typeof channel,
      'relay-rebound'
    )
    void staleCleanup.close()
    const staleDetach = staleCleanup.detachIfRetained()
    rebound = true
    thirdClose.resolve({ closed: false })
    await staleDetach
    expect(detachCount).toBe(0)
  })

  it('keeps an opensEnded relay attachable while stdout is still draining so late tail lines are not deleted', async () => {
    registerReattachableProviderRelayAgent('acp-opens-ended', {
      provider: 'acp',
      opensEnded: true
    })
    const chatKey = `chat-opens-ended-${Date.now()}`
    chatKeys.push(chatKey)
    let childStdout: PassThrough | null = null
    const { dir, host, calls } = await createTestHost({
      prefix: 'orca-relay-opens-ended-tail-',
      closeResults: [
        { root: 'exited', tree: 'live' },
        { root: 'exited', tree: 'exited' }
      ],
      keepStdoutOpenOnExit: true,
      onCreated: (stdout) => {
        childStdout = stdout
      }
    })
    const relayId = await spawnTestRelay(host, dir, chatKey, 'acp-opens-ended')
    await expect(host.close(relayId, undefined)).resolves.toBe(false)
    expect(host.list([relayId]).relays[0].outputEnded).toBeUndefined()

    const record = relayedRecord(chatKey, relayId, 'acp', 'tok-acp')
    installProviderRelayRunGate((key) =>
      key === chatKey ? providerRelayRunLiveness(record, { fresh: true }) : Promise.resolve('gone')
    )

    // Snapshot while 0 unread lines exist; then a final line arrives before reattach runs.
    expect(await providerRelayRunLiveness(record, { fresh: true })).toBe('kept')
    childStdout!.write('{"type":"final-tail"}\n')
    await turns()

    calls.length = 0
    const reattached = await launchRelayedProviderProcess(
      { command: '/usr/bin/acp', args: [], cwd: dir },
      { chatKey, markers: { agent: 'acp-opens-ended', markers: [] }, only: 'reattach' }
    )
    expect(reattached).not.toBeNull()
    expect(calls).toContain('relayAttach')
    expect(calls).not.toContain('relayClose')

    const received: string[] = []
    reattached!.child.stdout.on('data', (chunk: Buffer) => received.push(chunk.toString('utf8')))
    reattached!.child.releaseOutput()
    childStdout!.end()
    await vi.waitFor(() => {
      expect(received.join('')).toContain('{"type":"final-tail"}')
      expect(host.list([relayId]).relays[0]).toMatchObject({
        outputEnded: true,
        ackedSeq: 1,
        attached: false
      })
    })

    // Once stdout ended and unread output is acked, settlement retries close and proves tree exit.
    await expect(
      launchRelayedProviderProcess(
        { command: '/usr/bin/acp', args: [], cwd: dir },
        { chatKey, markers: { agent: 'acp-opens-ended', markers: [] }, only: 'reattach' }
      )
    ).resolves.toBeNull()
    expect(host.list([relayId]).relays).toHaveLength(0)
  })

  it('preserves draining ACP tail on pre-outputEnded daemons, skips version probes until drained and proven closed, then settles and probes once', async () => {
    registerReattachableProviderRelayAgent('acp-opens-ended', {
      provider: 'acp',
      opensEnded: true
    })
    const chatKey = `chat-acp-version-${Date.now()}`
    chatKeys.push(chatKey)
    let childStdout: PassThrough | null = null
    const { dir, host, client, calls, setOmitCloseFlag, setAdvertiseClosesFinished } =
      await createTestHost({
        prefix: 'orca-relay-acp-version-',
        closeResults: [
          { root: 'exited', tree: 'live' },
          { root: 'exited', tree: 'live' },
          { root: 'exited', tree: 'live' },
          { root: 'exited', tree: 'exited' }
        ],
        keepStdoutOpenOnExit: true,
        onCreated: (stdout) => {
          childStdout = stdout
        }
      })
    // Simulate a surviving v67 (pre-#56229) daemon that omits closesFinishedRelays and outputEnded.
    setAdvertiseClosesFinished(false)
    const relayId = await spawnTestRelay(host, dir, chatKey, 'acp-opens-ended')
    await expect(host.close(relayId, undefined)).resolves.toBe(false)

    const record = relayedRecord(chatKey, relayId, 'acp', 'tok-acp-old')
    installProviderRelayRunGate((key) =>
      key === chatKey ? providerRelayRunLiveness(record, { fresh: true }) : Promise.resolve('gone')
    )
    expect(await providerRelayRunLiveness(record, { fresh: true })).toBe('kept')
    expect(keptRunningProviderRelayPid(chatKey)).toBe(42_535)
    expect(providerRelayKeptFromLastRun(chatKey)).toBe(true)

    let versionReads = 0
    const probe = async () => {
      versionReads += 1
      return { version: '1.2.3' }
    }
    const spec = { agent: 'opencode', minimumVersions: [] }

    // Before relayExit proves stdout ended on the v67 daemon: preflight must skip probing and MUST NOT close/delete the relay.
    calls.length = 0
    const skipped = await checkAcpLaunchVersion(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test checks version probe gating with minimal AcpLaunchSpec fields.
      spec as never,
      { command: '/usr/bin/acp', prefixArgs: [], cwd: dir, env: {}, chat: chatKey },
      true,
      probe
    )
    expect(skipped).toEqual({ status: 'unknown', version: null })
    expect(versionReads).toBe(0)
    expect(takeAcpKeptVersionSkip(chatKey)).toBe(true)
    expect(calls).not.toContain('relayClose')
    expect(host.list([relayId]).relays).toHaveLength(1)

    // A final ACP line arrives while stdout is still draining; reattach replays it and observes relayExit once stdout ends.
    childStdout!.write('{"type":"legacy-final-tail"}\n')
    await turns()

    calls.length = 0
    const reattached = await launchRelayedProviderProcess(
      { command: '/usr/bin/acp', args: [], cwd: dir },
      { chatKey, markers: { agent: 'acp-opens-ended', markers: [] }, only: 'reattach' }
    )
    expect(reattached).not.toBeNull()
    expect(calls).toContain('relayAttach')
    expect(calls).not.toContain('relayClose')

    const received: string[] = []
    reattached!.child.stdout.on('data', (chunk: Buffer) => received.push(chunk.toString('utf8')))
    reattached!.child.releaseOutput()
    childStdout!.end()
    await vi.waitFor(() => {
      expect(received.join('')).toContain('{"type":"legacy-final-tail"}')
      expect(host.list([relayId]).relays[0]).toMatchObject({
        ackedSeq: 1,
        attached: false
      })
    })

    // Settling via verifySingleRelay on a pre-outputEnded daemon returning {} must keep relayExit evidence while still listed.
    setOmitCloseFlag(true)
    await expect(
      settleEndedKeptProviderRelay(
        chatKey,
        {
          channel: providerRelayChannel(client),
          info: host.list([relayId]).relays[0],
          daemonInstance: INSTANCE,
          reportsOutputEnded: false
        },
        { connected: true, endedSince: true }
      )
    ).resolves.toBeNull()
    setOmitCloseFlag(false)
    expect(host.list([relayId]).relays).toHaveLength(1)

    // After relayExit proved stdout ended and unread output is acked, the v67 relay is gone even if treeCloseUnproven is set.
    expect(await providerRelayRunLiveness(record, { fresh: true })).toBe('gone')
    expect(keptRunningProviderRelayPid(chatKey)).toBeNull()

    // Version probe runs once and skippedForKept stays false without waiting on tree proof.
    const checked = await checkAcpLaunchVersion(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test checks version probe gating with minimal AcpLaunchSpec fields.
      spec as never,
      { command: '/usr/bin/acp', prefixArgs: [], cwd: dir, env: {}, chat: chatKey },
      true,
      probe
    )
    expect(checked.version).toBe('1.2.3')
    expect(versionReads).toBe(1)
    expect(takeAcpKeptVersionSkip(chatKey)).toBe(false)
    expect(keptProviderRelay(chatKey)).toBeUndefined()
    expect(await providerRelayRunLiveness(record, { fresh: true })).toBe('gone')
    await vi.waitFor(() => expect(host.list([relayId]).relays).toHaveLength(0))
  })

  it('selects refusal reason from the single verification snapshot when saved info.exit was null', async () => {
    registerReattachableProviderRelayAgent('claude-code', { provider: 'claude' })
    const chatKey = `chat-verify-reason-${Date.now()}`
    chatKeys.push(chatKey)
    const { dir, host, client } = await createTestHost({
      prefix: 'orca-relay-verify-reason-',
      closeResults: [{ root: 'exited', tree: 'live' }]
    })
    const channel = providerRelayChannel(client)
    const relayId = await spawnTestRelay(host, dir, chatKey)
    const staleLiveInfo = host.list([relayId]).relays[0]
    expect(staleLiveInfo.exit).toBeNull()
    const staleRelay = { channel, info: staleLiveInfo, daemonInstance: INSTANCE }

    // While verified live, attach failure reports attach-failed.
    await expect(
      settleEndedKeptProviderRelay(chatKey, staleRelay, { connected: true })
    ).rejects.toMatchObject({ code: 'attach-failed' })

    // Once the relay exits with unproven tree close, the same stale info settles as gone.
    await expect(host.close(relayId, undefined)).resolves.toBe(false)
    expect(host.list([relayId]).relays[0]).toMatchObject({ treeCloseUnproven: true })
    await expect(
      settleEndedKeptProviderRelay(chatKey, staleRelay, { connected: true })
    ).resolves.toBeNull()
  })
})
