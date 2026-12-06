import { EventEmitter } from 'node:events'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { setAppEnvironment, type AppEnvironment } from '../../shared/app-lifecycle/app-environment'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type { ManagedProviderProcess } from '../provider-process/managed-provider-process'
import type { ProviderProcessCloseResult } from '../provider-process/provider-process-close'
import { ProviderRelayHost } from '../daemon/provider-relay/provider-relay-host'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { installProviderRelayRoute, type ProviderRelayRunRecord } from './app-provider-relays'
export const INSTANCE = 'daemon-start-56535'
export const endedSettlementTempDirs: string[] = []
export const endedSettlementHosts: ProviderRelayHost[] = []

setAppEnvironment({
  getPath: () => '.',
  getAppPath: () => process.cwd(),
  getVersion: () => '0.0.0-test',
  isPackaged: () => false,
  onWillQuit: () => {},
  exit: () => {},
  getAppMetrics: () => []
} satisfies AppEnvironment)
export function fakeManagedProcess(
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
  type ExitInfo = { code: number | null; signal: NodeJS.Signals | null; processless: boolean }
  const exitListeners: ((exit: ExitInfo) => void)[] = []
  let exited = false
  let lastCloseResult: ProviderProcessCloseResult | null = null
  let exitStatus: ExitInfo | null = null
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
    onExit: (listener: (exit: ExitInfo) => void) => {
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
export function createHostDaemonClient(host: ProviderRelayHost, clientId = 'client-1') {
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
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes valid ProviderRelaySpawnSpec.
          const spawned = await host.spawn(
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
        case 'relayList':
          listPayloads.push(payload)
          return {
            ...host.list(
              Array.isArray(payload?.relayIds) ? payload.relayIds : undefined,
              payload?.chatKeys
            ),
            daemonInstance: activeInstance,
            ...(advertiseClosesFinished ? { closesFinishedRelays: true as const } : {})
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
export async function createTestHost(options: {
  prefix: string
  closeResults?: ProviderProcessCloseResult[]
  clientId?: string
  keepStdoutOpenOnExit?: boolean
  onCreated?: (stdout: PassThrough) => void
}) {
  const dir = await mkdtemp(join(tmpdir(), options.prefix))
  endedSettlementTempDirs.push(dir)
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
        treeVerdict: 'unverifiable',
        forcedReapAttempted: false
      })
    })
  })
  endedSettlementHosts.push(host)
  const daemon = createHostDaemonClient(host, options.clientId)
  installProviderRelayRoute({
    appVersion: '1.4.288',
    idleStopMs: () => null,
    current: async () => daemon.client,
    all: async () => [daemon.client]
  })
  return { dir, host, ...daemon }
}
export function relayedRecord(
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

export async function spawnTestRelay(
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

export const turns = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}
