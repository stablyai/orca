import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type { ManagedProviderProcess } from '../provider-process/managed-provider-process'
import type { ProviderProcessCloseResult } from '../provider-process/provider-process-close'
import { ProviderRelayHost } from '../daemon/provider-relay/provider-relay-host'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import {
  forgetProviderRelayRunVerdict,
  installProviderRelayRoute,
  installProviderRelayRunGate,
  type ProviderRelayRunRecord
} from './app-provider-relays'
import { createHostDaemonClient } from './provider-relay-host-daemon-client.test-fixture'
import { forgetListedProviderRelayChat } from './provider-relay-launch-inventory'

// A real daemon relay host behind a client stub, so app-side relay code runs against the daemon's
// own spawn, attach, close and listing.

const tempDirs: string[] = []
/** Chats a test used; `cleanupTestRelayHosts` forgets what the relay inventory kept for them. */
export const chatKeys: string[] = []
const hosts: ProviderRelayHost[] = []
export const INSTANCE = 'daemon-start-56535'

/** The pid its agents report unless a test names one. */
const AGENT_PID = 42_535

function fakeManagedProcess(
  nextCloseResult: () => ProviderProcessCloseResult,
  options?: {
    keepStdoutOpenOnExit?: boolean
    onCreated?: (stdout: PassThrough, stdin: PassThrough) => void
    pid?: number
  }
): ManagedProviderProcess {
  const child = Object.assign(new EventEmitter(), {
    pid: options?.pid ?? AGENT_PID,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    ready: Promise.resolve()
  })
  options?.onCreated?.(child.stdout, child.stdin)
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

export async function createTestHost(options: {
  prefix: string
  closeResults?: ProviderProcessCloseResult[]
  clientId?: string
  keepStdoutOpenOnExit?: boolean
  onCreated?: (stdout: PassThrough, stdin: PassThrough) => void
  /** The pid its agents report. */
  agentPid?: number
  /** Its own daemon start, for a test whose answer must not be one another test's start left. */
  instance?: string
}) {
  const dir = await mkdtemp(join(tmpdir(), options.prefix))
  tempDirs.push(dir)
  const queue = [...(options.closeResults ?? [{ root: 'exited', tree: 'exited' }])]
  const host = new ProviderRelayHost({
    runtimeDir: dir,
    appVersion: '1.4.288',
    entryPath: null,
    platform: 'linux',
    daemonInstance: options.instance ?? INSTANCE,
    acceptsWork: () => true,
    onLiveCountChanged: () => {},
    log: () => {},
    prepareDirectory: async () => ({
      directory: dir,
      spawn: () =>
        fakeManagedProcess(() => queue.shift() ?? { root: 'exited', tree: 'exited' }, {
          keepStdoutOpenOnExit: options.keepStdoutOpenOnExit,
          onCreated: options.onCreated,
          pid: options.agentPid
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
  const daemon = createHostDaemonClient(
    host,
    options.clientId ?? 'client-1',
    options.instance ?? INSTANCE
  )
  routeTestRelayClients(daemon.client)
  return {
    dir,
    host,
    ...daemon,
    /** From now on the daemon's closes prove the whole tree closed. */
    proveCloses: () => {
      queue.length = 0
    },
    /** The daemon's next close ends the agent without proving its tree closed. */
    leaveNextCloseUnproven: () => {
      queue.unshift({ root: 'exited', tree: 'unverifiable' })
    }
  }
}

/** The app's daemons: new agents start under `current`; `older` ones only keep what they ran. */
export function routeTestRelayClients(current: DaemonClient, older: DaemonClient[] = []): void {
  installProviderRelayRoute({
    appVersion: '1.4.288',
    idleStopMs: () => null,
    current: async () => current,
    all: async () => [current, ...older]
  })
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
        pid: AGENT_PID,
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

/** After each test: no gate or route stays installed, and nothing its hosts or chats left remains. */
export async function cleanupTestRelayHosts(): Promise<void> {
  installProviderRelayRunGate(null)
  installProviderRelayRoute(null)
  await Promise.all(hosts.splice(0).map((host) => host.dispose()))
  for (const key of chatKeys.splice(0)) {
    forgetListedProviderRelayChat(key)
    forgetProviderRelayRunVerdict(key)
  }
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
}
