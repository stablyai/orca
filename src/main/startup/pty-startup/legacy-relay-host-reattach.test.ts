import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { daemonRuntimeDirFor } from '../../daemon/endpoint/publication/daemon-runtime-dir'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../daemon/launch/daemon-spawner'
import { PREVIOUS_DAEMON_PROTOCOL_VERSIONS } from '../../daemon/protocol/daemon-protocol-version'
import {
  relayRuntimeDirFor,
  shutdownLazyRelayClient
} from '../../daemon/provider-relay/lazy-relay-daemon-host'
import {
  disconnectDaemon,
  installDaemonProvider
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import type { DaemonProvider } from '../../daemon/providers/lifecycle/daemon-provider-routing'
import { LEGACY_RELAY_RECHECK_MS } from '../../daemon/providers/routing/daemon-legacy-idle-retirement'
import { DaemonRelayServer } from '../../daemon/server/daemon-relay-server'
import { DaemonClient } from '../../daemon/transport/client/daemon-client'
import {
  installProviderRelayRoute,
  installProviderRelayRunGate,
  keptProviderRelay,
  launchRelayedProviderProcess,
  providerRelayRunLiveness,
  registerReattachableProviderRelayAgent
} from '../../provider-relay/app-provider-relays'
import { providerRelayRoute } from '../../provider-relay/provider-relay-route'
import { ProviderRelayChannel } from '../../provider-relay/provider-relay-channel'
import { resolveProviderExecPath } from '../../provider-process/provider-exec-path'
import { bindTerminalRuntimeStartupServices } from './main-process-pty-startup'

vi.mock('electron', () => ({
  app: {
    getVersion: () => '1.4.289',
    getPath: () => os.tmpdir(),
    getAppPath: () => process.cwd(),
    isPackaged: false
  }
}))

const describeUnix = process.platform === 'win32' ? describe.skip : describe
const PREVIOUS_PROTOCOL_VERSION = PREVIOUS_DAEMON_PROTOCOL_VERSIONS.at(-1)!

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

describeUnix(
  'legacy relay-only host reattach through route.all() and providerRelayRunLiveness',
  () => {
    const tempDirs: string[] = []
    let legacyServer: DaemonRelayServer | null = null
    let v67Client: DaemonClient | null = null

    afterEach(async () => {
      vi.useRealTimers()
      installProviderRelayRunGate(null)
      installProviderRelayRoute(null)
      v67Client?.disconnect()
      v67Client = null
      await disconnectDaemon()
      await shutdownLazyRelayClient({ killDaemon: false })
      if (legacyServer) {
        await legacyServer.shutdown().catch(() => {})
        legacyServer = null
      }
      await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
    })

    it('finds an older-version relay host holding an agent, reattaches without returning unknown, and retires it once drained', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
      const userDataDir = await mkdtemp(join(os.tmpdir(), 'orca-legacy-relay-wire-'))
      tempDirs.push(userDataDir)
      setAppEnvironment({
        isPackaged: () => false,
        getPath: () => userDataDir,
        getAppPath: () => process.cwd(),
        getVersion: () => '1.4.289',
        onWillQuit: () => {},
        exit: () => {},
        getAppMetrics: () => []
      })

      const primaryRuntimeDir = daemonRuntimeDirFor(userDataDir)
      const relayRuntimeDir = relayRuntimeDirFor(primaryRuntimeDir)
      await mkdir(relayRuntimeDir, { recursive: true, mode: 0o700 })

      // Simulate a surviving v67 relay-only daemon left behind after upgrading to current PROTOCOL_VERSION.
      const launchNonce = randomUUID()
      const startedAtMs = Math.round(Date.now() - process.uptime() * 1000)
      let idleShutdownFired = false
      const legacySocketPath = getDaemonSocketPath(relayRuntimeDir, PREVIOUS_PROTOCOL_VERSION)
      const legacyTokenPath = getDaemonTokenPath(relayRuntimeDir, PREVIOUS_PROTOCOL_VERSION)
      const legacyPidPath = getDaemonPidPath(relayRuntimeDir, PREVIOUS_PROTOCOL_VERSION)
      legacyServer = new DaemonRelayServer({
        socketPath: legacySocketPath,
        tokenPath: legacyTokenPath,
        pidPath: legacyPidPath,
        launchNonce,
        startedAtMs,
        protocolVersion: PREVIOUS_PROTOCOL_VERSION,
        onIdleShutdown: () => {
          idleShutdownFired = true
        }
      })
      await legacyServer.start()

      // Spawn a real stub agent under the v67 relay-only daemon, attach once, then detach and disconnect.
      const chatKey = `chat-${randomUUID()}`
      const agentKind = 'legacy-relay-reattach-test-agent'
      const providerKind = 'legacy-relay-reattach-test-provider'
      registerReattachableProviderRelayAgent(agentKind, { provider: providerKind })

      v67Client = new DaemonClient({
        socketPath: legacySocketPath,
        tokenPath: legacyTokenPath,
        protocolVersion: PREVIOUS_PROTOCOL_VERSION
      })
      await v67Client.ensureConnected()
      const spawnChannel = new ProviderRelayChannel(v67Client)
      const spawned = await spawnChannel.spawn(
        {
          command: process.execPath,
          args: ['-e', ECHO_AGENT_SCRIPT],
          cwd: userDataDir,
          env: { PATH: process.env.PATH ?? '' },
          ownerExecutable: resolveProviderExecPath(process.platform)
        },
        chatKey,
        { idleStopMs: null, markers: [] },
        agentKind
      )
      expect('relayId' in spawned).toBe(true)
      if (!('relayId' in spawned)) {
        return
      }
      await spawnChannel.detach(spawned.relayId, { idleStopMs: null, markers: [] })
      v67Client.disconnect()
      v67Client = null

      // Install a primary provider whose daemon does not host provider relays (matching Rust terminal host)
      // and bind the real startup route wiring (`route.all()` + `providerRelayRunLiveness`).
      const primaryClientStub = {
        getDaemonIdentity: () => ({
          pid: process.pid,
          startedAtMs,
          launchNonce: 'primary-rust-host'
        }),
        isConnected: () => true
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implementing only the DaemonProvider methods exercised by getProviderRelayHostClients and disconnectDaemon.
      const primaryProviderStub = {
        getProviderRelayClient: () => primaryClientStub,
        getProviderProcessClient: () => primaryClientStub,
        getLastAuthenticatedDaemonIdentity: () => primaryClientStub.getDaemonIdentity(),
        disconnectOnly: async () => {},
        dispose: () => {}
      } as unknown as DaemonProvider
      installDaemonProvider(null, primaryProviderStub)

      bindTerminalRuntimeStartupServices(
        Promise.resolve({
          firstWindowReady: Promise.resolve(),
          localPtyReady: Promise.resolve(),
          localPtyProviderReady: Promise.resolve()
        })
      )

      const chatRecord = {
        sessionId: chatKey,
        provider: providerKind,
        location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
        lastRunPlacement: {
          fence: 1,
          kind: 'relayed' as const,
          daemon: { instance: launchNonce, pid: process.pid, startedAtMs },
          relayId: spawned.relayId,
          agent: {
            hostId: LOCAL_EXECUTION_HOST_ID,
            pid: spawned.pid,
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

      // Real wiring check: providerRelayRunLiveness -> route.all() -> adoptExistingLazyRelayClients.
      const verdict = await providerRelayRunLiveness(chatRecord, { fresh: true })
      expect(verdict).toBe('kept')
      expect(keptProviderRelay(chatKey)?.info.relayId).toBe(spawned.relayId)

      // Reattach to the still-running agent on the older-version relay host and exchange a message.
      const reattached = await launchRelayedProviderProcess(
        { command: process.execPath, args: ['-e', ECHO_AGENT_SCRIPT], cwd: userDataDir, env: {} },
        {
          chatKey,
          markers: { agent: agentKind, markers: [] },
          durable: async () => true
        }
      )
      expect(reattached?.reattached).toBe(true)
      expect(reattached?.child.pid).toBe(spawned.pid)

      const receivedLines: string[] = []
      reattached!.child.stdout.setEncoding('utf8')
      reattached!.child.stdout.on('data', (chunk: string) => {
        for (const line of chunk.split('\n')) {
          if (line.trim()) {
            receivedLines.push(line.trim())
          }
        }
      })

      // Send a turn to the reattached agent, then tell it to exit so the legacy relay host drains.
      reattached!.child.stdin.write('hello-after-upgrade\n')
      await vi.waitFor(
        () =>
          expect(receivedLines.some((line) => line.includes('"line":"hello-after-upgrade"'))).toBe(
            true
          ),
        { timeout: 5_000 }
      )

      const exited = new Promise<void>((resolve) => {
        reattached!.child.once('close', () => resolve())
      })
      reattached!.child.stdin.write('bye\n')
      await exited
      // Wait for the attached child's final relayAck to drain the relay on the v67 host, then advance the backoff timer.
      await vi.waitFor(
        async () => {
          expect(await providerRelayRunLiveness(chatRecord, { fresh: true })).toBe('gone')
        },
        { timeout: 5_000 }
      )
      await vi.advanceTimersByTimeAsync(LEGACY_RELAY_RECHECK_MS)
      await vi.waitFor(() => expect(idleShutdownFired).toBe(true), { timeout: 5_000 })
    })

    it('preserves disconnected relay-capable adapter clients in route.all() and reconnects them in route.current()', async () => {
      const userDataDir = await mkdtemp(join(os.tmpdir(), 'orca-disconnected-relay-route-'))
      tempDirs.push(userDataDir)
      setAppEnvironment({
        isPackaged: () => false,
        getPath: () => userDataDir,
        getAppPath: () => process.cwd(),
        getVersion: () => '1.4.291',
        onWillQuit: () => {},
        exit: () => {},
        getAppMetrics: () => []
      })

      const runtimeDir = daemonRuntimeDirFor(userDataDir)
      await mkdir(runtimeDir, { recursive: true, mode: 0o700 })
      const launchNonce = randomUUID()
      const startedAtMs = Math.round(Date.now() - process.uptime() * 1000)
      const socketPath = getDaemonSocketPath(runtimeDir, PREVIOUS_PROTOCOL_VERSION)
      const tokenPath = getDaemonTokenPath(runtimeDir, PREVIOUS_PROTOCOL_VERSION)
      const pidPath = getDaemonPidPath(runtimeDir, PREVIOUS_PROTOCOL_VERSION)
      legacyServer = new DaemonRelayServer({
        socketPath,
        tokenPath,
        pidPath,
        launchNonce,
        startedAtMs,
        protocolVersion: PREVIOUS_PROTOCOL_VERSION
      })
      await legacyServer.start()

      const chatKey = `chat-disconnected-${randomUUID()}`
      const agentKind = 'disconnected-relay-test-agent'
      const providerKind = 'disconnected-relay-test-provider'
      registerReattachableProviderRelayAgent(agentKind, { provider: providerKind })

      v67Client = new DaemonClient({
        socketPath,
        tokenPath,
        protocolVersion: PREVIOUS_PROTOCOL_VERSION
      })
      await v67Client.ensureConnected()
      const spawnChannel = new ProviderRelayChannel(v67Client)
      const spawned = await spawnChannel.spawn(
        {
          command: process.execPath,
          args: ['-e', ECHO_AGENT_SCRIPT],
          cwd: userDataDir,
          env: { PATH: process.env.PATH ?? '' },
          ownerExecutable: resolveProviderExecPath(process.platform)
        },
        chatKey,
        { idleStopMs: null, markers: [] },
        agentKind
      )
      expect('relayId' in spawned).toBe(true)
      if (!('relayId' in spawned)) {
        return
      }
      await spawnChannel.detach(spawned.relayId, { idleStopMs: null, markers: [] })
      // Disconnect the primary relay client so getDaemonIdentity() is null when route.all()/current() run.
      v67Client.disconnect()
      expect(v67Client.getDaemonIdentity()).toBeNull()

      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implementing only the DaemonProvider methods exercised by getProviderRelayHostClient(s) and disconnectDaemon.
      const primaryProviderStub = {
        getProviderRelayClient: () => v67Client,
        getProviderProcessClient: () => v67Client,
        getLastAuthenticatedDaemonIdentity: () => null,
        disconnectOnly: async () => {},
        dispose: () => {}
      } as unknown as DaemonProvider
      installDaemonProvider(null, primaryProviderStub)

      bindTerminalRuntimeStartupServices(
        Promise.resolve({
          firstWindowReady: Promise.resolve(),
          localPtyReady: Promise.resolve(),
          localPtyProviderReady: Promise.resolve()
        })
      )

      const chatRecord = {
        sessionId: chatKey,
        provider: providerKind,
        location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
        lastRunPlacement: {
          fence: 1,
          kind: 'relayed' as const,
          daemon: { instance: launchNonce, pid: process.pid, startedAtMs },
          relayId: spawned.relayId,
          agent: {
            hostId: LOCAL_EXECUTION_HOST_ID,
            pid: spawned.pid,
            processStartTimeMs: startedAtMs,
            spawnToken: 'test-token'
          }
        }
      }

      // route.all() must preserve the disconnected client so providerRelayRunLiveness reconnects it instead of returning unknown.
      expect(await providerRelayRunLiveness(chatRecord, { fresh: true })).toBe('kept')
      expect(keptProviderRelay(chatKey)?.info.relayId).toBe(spawned.relayId)

      // Disconnect again and verify route.current() reconnects the primary relay client instead of falling back to lazy relay.
      v67Client.disconnect()
      expect(v67Client.getDaemonIdentity()).toBeNull()
      const current = await providerRelayRoute()?.current()
      expect(current).toBe(v67Client)
      expect(v67Client.getDaemonIdentity()?.launchNonce).toBe(launchNonce)

      // When an unavailable primary daemon was NOT relay-capable (e.g. disconnected Rust host),
      // route.current() must still fall back to the healthy dedicated lazy relay daemon.
      const relayDir = relayRuntimeDirFor(runtimeDir)
      await mkdir(relayDir, { recursive: true, mode: 0o700 })
      const currentRelayNonce = randomUUID()
      const lazyRelayServer = new DaemonRelayServer({
        socketPath: getDaemonSocketPath(relayDir),
        tokenPath: getDaemonTokenPath(relayDir),
        pidPath: getDaemonPidPath(relayDir),
        launchNonce: currentRelayNonce,
        startedAtMs
      })
      await lazyRelayServer.start()
      try {
        let rustConnectAttempts = 0
        const unavailableRustClient = {
          getDaemonIdentity: () => null,
          ensureConnectedWithin: async () => {
            rustConnectAttempts += 1
            throw new Error('primary unavailable')
          },
          isConnected: () => false
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implementing only the DaemonProvider methods exercised by getProviderRelayHostClient(s) and disconnectDaemon.
        const unavailableRustProvider = {
          getProviderRelayClient: () => unavailableRustClient,
          getProviderProcessClient: () => unavailableRustClient,
          getLastAuthenticatedDaemonIdentity: () => ({
            pid: process.pid,
            startedAtMs,
            launchNonce: 'primary-rust-host'
          }),
          disconnectOnly: async () => {},
          dispose: () => {}
        } as unknown as DaemonProvider
        installDaemonProvider(null, unavailableRustProvider)

        const fallback = await providerRelayRoute()?.current()
        expect(fallback?.getDaemonIdentity()?.launchNonce).toBe(currentRelayNonce)
        // Must skip waiting on a disconnected primary already known not to support providerRelay.
        expect(rustConnectAttempts).toBe(0)
      } finally {
        await shutdownLazyRelayClient({ killDaemon: false })
        await lazyRelayServer.shutdown().catch(() => {})
      }
    })
  }
)
