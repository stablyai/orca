import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { DaemonClientListeners } from '../daemon/transport/client/daemon-client-listener-registry'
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
  forgetListedProviderRelayChat,
  keptProviderRelaySpawnToken,
  keptRunningProviderRelayPid
} from './provider-relay-launch-inventory'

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
    connectedListeners: new DaemonClientListeners<() => void>(),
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
})
