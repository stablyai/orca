import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { keptGrantOwnerFolders } from '../bots/tool-relay/kept-tool-grants'
import { ToolRelayFronts } from '../bots/tool-relay/bot-tool-relay-fronts'
import { newerDaemonRelayProbes } from '../daemon/providers/routing/daemon-newer-protocol-relay-clients'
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
  beginProviderRelayQuit,
  detachProviderRelayForQuit,
  installProviderRelayRoute,
  installProviderRelayRunGate,
  launchRelayedProviderProcess,
  providerRelayDetachesSettled,
  providerRelayHandedOffAtQuit,
  providerRelayRunLiveness,
  registerReattachableProviderRelayAgent,
  trackProviderRelayQuitWork
} from './app-provider-relays'
import { quitKeepsStructuredAgent } from '../native-chat/agent-session-wire/termination/structured-agent-session-quit-keeps-agent'
import { installHostDaemonProviderRelayRoute } from './host-daemon-provider-relay-route'
import { terminalDaemonIsEphemeral } from './ephemeral-terminal-daemon'
import { tracksProviderRelayOwnership } from './provider-relay-ownership'
import { providerRelayRoute } from './provider-relay-route'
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

  it('stays gated on Windows and WSL hosts, and installs route + kept grants on POSIX', async () => {
    const winInstalled = installHostDaemonProviderRelayRoute({
      daemonReady: () => Promise.resolve(),
      appVersion: '1.4.290',
      settings: () => ({}),
      bots: () => [],
      platform: 'win32',
      isWslHost: () => false
    })
    expect(winInstalled).toBe(false)
    expect(providerRelayRoute()).toBeNull()

    const wslInstalled = installHostDaemonProviderRelayRoute({
      daemonReady: () => Promise.resolve(),
      appVersion: '1.4.290',
      settings: () => ({}),
      bots: () => [],
      platform: 'linux',
      isWslHost: () => true
    })
    expect(wslInstalled).toBe(false)
    expect(providerRelayRoute()).toBeNull()

    // A container's daemon dies with the server, so quit must stop chats with resume markers.
    const ephemeralInstalled = installHostDaemonProviderRelayRoute({
      daemonReady: () => Promise.resolve(),
      appVersion: '1.4.290',
      settings: () => ({}),
      bots: () => [],
      platform: 'linux',
      isWslHost: () => false,
      ephemeralDaemon: () => true
    })
    expect(ephemeralInstalled).toBe(false)
    expect(providerRelayRoute()).toBeNull()
    expect(terminalDaemonIsEphemeral({}, 1)).toBe(true)
    expect(terminalDaemonIsEphemeral({ ORCA_EPHEMERAL_DAEMON: '1' }, 4242)).toBe(true)
    expect(terminalDaemonIsEphemeral({ ORCA_EPHEMERAL_DAEMON: '0' }, 1)).toBe(false)
    expect(terminalDaemonIsEphemeral({}, 4242)).toBe(false)

    const posixInstalled = installHostDaemonProviderRelayRoute({
      daemonReady: () => Promise.reject(new Error('daemon failed to start')),
      appVersion: '1.4.290',
      settings: () => ({ nativeChatIdleStopMinutes: 15 }),
      bots: () => [{ id: 'bot-1', folder: '/tmp/bot-1', hostMcpServers: false }],
      platform: 'linux',
      isWslHost: () => false
    })
    expect(posixInstalled).toBe(true)
    expect(tracksProviderRelayOwnership()).toBe(true)
    const route = providerRelayRoute()
    expect(route).not.toBeNull()
    expect(route?.idleStopMs()).toBe(15 * 60_000)
    // Failed daemonReady() degrades cleanly instead of throwing.
    await expect(route?.current()).resolves.toBeNull()
    await expect(route?.all()).resolves.toEqual([])
    expect(keptGrantOwnerFolders()('bot-1')).toBeDefined()
    expect(keptGrantOwnerFolders()('missing-bot')).toBeNull()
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

  it('preserves disconnected daemon clients in route.all() so downgrade recovery can connect them', async () => {
    const disconnectedClient = new DaemonClient({
      socketPath: '/tmp/nonexistent-newer-daemon.sock',
      tokenPath: '/tmp/nonexistent-newer-daemon.token',
      protocolVersion: PROTOCOL_VERSION + 1
    })
    clients.push(disconnectedClient)
    expect(disconnectedClient.getDaemonIdentity()).toBeNull()
    installDaemonProvider(null, makeFakeProvider(disconnectedClient))

    installHostDaemonProviderRelayRoute({
      daemonReady: () => Promise.resolve(),
      appVersion: '1.4.290',
      settings: () => ({}),
      bots: () => [],
      platform: 'linux',
      isWslHost: () => false
    })

    const all = await providerRelayRoute()!.all()
    expect(all).toContain(disconnectedClient)

    // ToolRelayFronts.serveAll() skips newer-protocol relay clients without connecting or watching them.
    const [newerClient] = newerDaemonRelayProbes({
      protocols: [PROTOCOL_VERSION + 1],
      instances: new Map([[PROTOCOL_VERSION + 1, 'newer-instance']]),
      runtimeDir: '/tmp/nonexistent-newer-daemon-runtime'
    })
    expect(newerClient).toBeDefined()
    clients.push(newerClient!)
    installProviderRelayRoute({
      current: async () => null,
      all: async () => [newerClient!],
      appVersion: '1.4.290',
      idleStopMs: () => null
    })
    const fronts = new ToolRelayFronts(
      () => {},
      () => {},
      () => {},
      () => {}
    )
    await fronts.serveAll()
    expect(fronts.watchedCount).toBe(0)
    fronts.close()
  })

  it('preserves quit handback classification when the daemon stream drops after beginProviderRelayQuit', async () => {
    const userData = await mkdtemp(join(os.tmpdir(), 'orca-host-quit-drop-'))
    tempDirs.push(userData)
    installTestAppEnv(userData)

    const runtimeDir = daemonRuntimeDirFor(userData)
    await mkdir(runtimeDir, { recursive: true, mode: 0o700 })
    const socketPath = getDaemonSocketPath(runtimeDir, PROTOCOL_VERSION)
    const tokenPath = getDaemonTokenPath(runtimeDir, PROTOCOL_VERSION)
    const pidPath = getDaemonPidPath(runtimeDir, PROTOCOL_VERSION)
    const server = new DaemonRelayServer({
      socketPath,
      tokenPath,
      pidPath,
      launchNonce: randomUUID(),
      startedAtMs: 1_700_000_000_000,
      // macOS relays only through a provider-host daemon that answers the folder probe.
      providerSpawn: true,
      protocolVersion: PROTOCOL_VERSION
    })
    servers.push(server)
    await server.start()

    const client = new DaemonClient({ socketPath, tokenPath, protocolVersion: PROTOCOL_VERSION })
    clients.push(client)
    await client.ensureConnectedWithin(5_000)
    installDaemonProvider(null, makeFakeProvider(client))
    registerReattachableProviderRelayAgent(TEST_AGENT, { provider: TEST_PROVIDER })

    installHostDaemonProviderRelayRoute({
      daemonReady: () => Promise.resolve(),
      appVersion: '1.4.290',
      settings: () => ({}),
      bots: () => [],
      platform: 'linux',
      isWslHost: () => false
    })

    const chatKey = `quit-drop-${randomUUID()}`
    const launched = await launchRelayedProviderProcess(
      { command: process.execPath, args: ['-e', ECHO_AGENT_SCRIPT], cwd: userData },
      { chatKey, markers: TEST_MARKERS, durable: async () => true }
    )
    expect(launched).not.toBeNull()
    await readNextLine(launched!.child, (line) => line.includes('"ready"'))

    // Quit begins, then the daemon stream drops involuntarily before chat eviction runs.
    beginProviderRelayQuit()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test reads DaemonClient's private controlSocket to simulate an involuntary transport drop.
    const { controlSocket } = client as unknown as { controlSocket: { destroy(): void } | null }
    expect(controlSocket).not.toBeNull()
    controlSocket!.destroy()

    await vi.waitFor(() => expect(launched!.child.handedOff).toBe(true))
    expect(providerRelayHandedOffAtQuit(chatKey)).toBe(true)
    expect(quitKeepsStructuredAgent(chatKey, { phase: 'ready', close: undefined })).toBe(true)

    // Cleanly stop the server so its child agent does not linger.
    await server.shutdown()
  })
})
