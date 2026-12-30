// @orca-isolated-worker -- It ends with terminal starts held until exit, which nothing takes back.
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { daemonRuntimeDirFor } from '../daemon/endpoint/publication/daemon-runtime-dir'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../daemon/launch/daemon-spawner'
import { PROTOCOL_VERSION } from '../daemon/protocol/daemon-protocol-version'
import {
  disconnectDaemon,
  installDaemonProvider
} from '../daemon/providers/lifecycle/daemon-provider-state'
import type { DaemonProvider } from '../daemon/providers/lifecycle/daemon-provider-routing'
import { DaemonRelayServer } from '../daemon/server/daemon-relay-server'
import { DaemonClient } from '../daemon/transport/client/daemon-client'
import {
  admitOrcadProviderRelaySpawn,
  bindOrcadStopTerminalAdmission,
  holdOrcadTerminalAdmissionUntilExit
} from '../orcad/host-lifecycle/managed-stop/orcad-stop-terminal-admission'
import {
  TerminalUpdateAdmission,
  TerminalUpdateAdmissionClosedError
} from '../runtime/terminal/stop/terminal-update-admission'
import {
  detachProviderRelayForQuit,
  installProviderRelayRoute,
  installProviderRelayRunGate,
  launchRelayedProviderProcess,
  providerRelayDetachesSettled,
  providerRelayRunLiveness,
  registerReattachableProviderRelayAgent,
  trackProviderRelayQuitWork
} from './app-provider-relays'
import { installHostDaemonProviderRelayRoute } from './host-daemon-provider-relay-route'
import type { ProviderRelayWorkMarkers } from './provider-relay-agent-markers'

const describeUnix = process.platform === 'win32' ? describe.skip : describe

const ECHO_AGENT_SCRIPT = `
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
console.log(JSON.stringify({ type: 'ready' }))
rl.on('line', (line) => {
  console.log(JSON.stringify({ type: 'echo', line }))
  if (line === 'bye') {
    process.exit(0)
  }
})
`

const TEST_AGENT = 'host-route-test-agent'
const TEST_PROVIDER = 'host-route-test-provider'
const TEST_MARKERS: ProviderRelayWorkMarkers = {
  agent: TEST_AGENT,
  markers: []
}

function makeFakeProvider(client: DaemonClient): DaemonProvider {
  const adapter = {
    protocolVersion: client.protocolVersion,
    getProviderRelayClient: () => client,
    disconnectOnly: async () => {
      client.disconnect()
    },
    dispose: () => {
      client.disconnect()
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the relay-client and disconnect surface of DaemonProvider is exercised.
  return adapter as unknown as DaemonProvider
}

function installTestAppEnv(userData: string): void {
  setAppEnvironment({
    getPath: () => userData,
    getAppPath: () => process.cwd(),
    getVersion: () => '1.4.290',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
}

function readNextLine(
  child: { stdout: NodeJS.ReadableStream },
  predicate: (line: string) => boolean,
  timeoutMs = 5_000
): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = ''
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error(`Timed out waiting for line; buffered=${buffer}`))
    }, timeoutMs)
    const onData = (chunk: Buffer | string) => {
      buffer += chunk.toString()
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        if (predicate(line)) {
          cleanup()
          resolve(line)
          return
        }
      }
    }
    const cleanup = () => {
      clearTimeout(timer)
      child.stdout.off('data', onData)
    }
    child.stdout.on('data', onData)
  })
}

describeUnix('installHostDaemonProviderRelayRoute', () => {
  const tempDirs: string[] = []
  const servers: DaemonRelayServer[] = []
  const clients: DaemonClient[] = []

  afterEach(async () => {
    installProviderRelayRunGate(null)
    installProviderRelayRoute(null)
    for (const client of clients.splice(0)) {
      client.disconnect()
    }
    await disconnectDaemon()
    for (const server of servers.splice(0)) {
      await server.shutdown().catch(() => {})
    }
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('hands a live relayed agent back across disconnect and reattaches the same PID, while fencing new spawns on managed stop', async () => {
    const userData = await mkdtemp(join(os.tmpdir(), 'orca-host-relay-'))
    tempDirs.push(userData)
    installTestAppEnv(userData)

    const runtimeDir = daemonRuntimeDirFor(userData)
    await mkdir(runtimeDir, { recursive: true, mode: 0o700 })
    const socketPath = getDaemonSocketPath(runtimeDir, PROTOCOL_VERSION)
    const tokenPath = getDaemonTokenPath(runtimeDir, PROTOCOL_VERSION)
    const pidPath = getDaemonPidPath(runtimeDir, PROTOCOL_VERSION)
    const launchNonce = randomUUID()
    const startedAtMs = 1_700_000_000_000
    const server = new DaemonRelayServer({
      socketPath,
      tokenPath,
      pidPath,
      launchNonce,
      startedAtMs,
      // macOS relays only through a provider-host daemon that answers the folder probe.
      providerSpawn: true,
      protocolVersion: PROTOCOL_VERSION
    })
    servers.push(server)
    await server.start()

    const firstClient = new DaemonClient({
      socketPath,
      tokenPath,
      protocolVersion: PROTOCOL_VERSION
    })
    clients.push(firstClient)
    await firstClient.ensureConnectedWithin(5_000)
    installDaemonProvider(null, makeFakeProvider(firstClient))

    registerReattachableProviderRelayAgent(TEST_AGENT, { provider: TEST_PROVIDER })
    const admission = new TerminalUpdateAdmission()
    bindOrcadStopTerminalAdmission(admission)

    installHostDaemonProviderRelayRoute({
      daemonReady: () => Promise.resolve(),
      appVersion: '1.4.290',
      settings: () => ({ nativeChatIdleStopMinutes: 30 }),
      bots: () => [],
      admitSpawn: admitOrcadProviderRelaySpawn,
      platform: 'linux',
      isWslHost: () => false
    })

    const chatKey = `headless-chat-${randomUUID()}`
    const first = await launchRelayedProviderProcess(
      { command: process.execPath, args: ['-e', ECHO_AGENT_SCRIPT], cwd: userData },
      { chatKey, markers: TEST_MARKERS, durable: async () => true }
    )
    expect(first).not.toBeNull()
    expect(first!.reattached).toBe(false)
    const originalPid = first!.child.pid
    const originalRelayId = first!.child.relayId
    await readNextLine(first!.child, (line) => line.includes('"ready"'))

    // Graceful handback: detach the relay, drain quit work, then disconnect the daemon.
    const lateHandOff = Promise.withResolvers<void>()
    trackProviderRelayQuitWork(lateHandOff.promise)
    const detached = await detachProviderRelayForQuit(chatKey, null)
    expect(detached).toBe(true)
    const settled = providerRelayDetachesSettled(Promise.resolve())
    lateHandOff.resolve()
    await settled
    await disconnectDaemon()

    // Same process survives host disconnect.
    expect(() => process.kill(originalPid, 0)).not.toThrow()

    // Restart: new client connects to the surviving daemon and reattaches the same relay and PID.
    const secondClient = new DaemonClient({
      socketPath,
      tokenPath,
      protocolVersion: PROTOCOL_VERSION
    })
    clients.push(secondClient)
    await secondClient.ensureConnectedWithin(5_000)
    installDaemonProvider(null, makeFakeProvider(secondClient))

    installHostDaemonProviderRelayRoute({
      daemonReady: () => Promise.resolve(),
      appVersion: '1.4.290',
      settings: () => ({ nativeChatIdleStopMinutes: 30 }),
      bots: () => [],
      admitSpawn: admitOrcadProviderRelaySpawn,
      platform: 'linux',
      isWslHost: () => false
    })

    const chatRecord = {
      sessionId: chatKey,
      provider: TEST_PROVIDER,
      location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
      lastRunPlacement: {
        fence: 1,
        kind: 'relayed' as const,
        daemon: { instance: launchNonce, pid: process.pid, startedAtMs },
        relayId: originalRelayId,
        agent: {
          hostId: LOCAL_EXECUTION_HOST_ID,
          pid: originalPid,
          processStartTimeMs: startedAtMs,
          spawnToken: 'test-token'
        }
      }
    }
    installProviderRelayRunGate((key) =>
      key === chatKey
        ? providerRelayRunLiveness(chatRecord, { fresh: true })
        : Promise.resolve('gone')
    )
    expect(await providerRelayRunLiveness(chatRecord, { fresh: true })).toBe('kept')

    const reattached = await launchRelayedProviderProcess(
      { command: process.execPath, args: ['-e', ECHO_AGENT_SCRIPT], cwd: userData },
      { chatKey, markers: TEST_MARKERS, durable: async () => true }
    )
    expect(reattached).not.toBeNull()
    expect(reattached!.reattached).toBe(true)
    expect(reattached!.child.pid).toBe(originalPid)
    expect(reattached!.child.relayId).toBe(originalRelayId)

    reattached!.child.stdin.write('hello-after-restart\n')
    const echoed = await readNextLine(reattached!.child, (line) =>
      line.includes('hello-after-restart')
    )
    expect(JSON.parse(echoed)).toEqual({ type: 'echo', line: 'hello-after-restart' })

    // Cleanly end the test agent so no child process lingers.
    reattached!.child.stdin.write('bye\n')
    await new Promise<void>((resolve) => reattached!.child.once('exit', () => resolve()))

    // Managed stop fences fresh relayed spawns.
    holdOrcadTerminalAdmissionUntilExit()
    await expect(
      launchRelayedProviderProcess(
        { command: process.execPath, args: ['-e', ECHO_AGENT_SCRIPT], cwd: userData },
        { chatKey: `fenced-${randomUUID()}`, markers: TEST_MARKERS }
      )
    ).rejects.toBeInstanceOf(TerminalUpdateAdmissionClosedError)
  })
})

// Race: disconnecting the daemon first left that chat's close waiting 20 s on a dead connection.
it('keeps the daemon until chat shutdown ends, even when no chat is attached yet at quit', async () => {
  const shutdown = Promise.withResolvers<void>()
  let settled = false
  const detaches = providerRelayDetachesSettled(shutdown.promise).then(() => {
    settled = true
  })
  await new Promise((resolve) => setImmediate(resolve))
  expect(settled).toBe(false)

  shutdown.resolve()
  await detaches
})
