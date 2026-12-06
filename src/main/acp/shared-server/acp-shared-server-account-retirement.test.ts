import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import {
  onAgySharedServersRetire,
  resetAgyDirectLoginRevisionForTesting,
  retireAgySharedServers
} from '../../antigravity/agy-direct-login-revision'
import type { ProviderProcessExit } from '../../provider-process/managed-provider-process'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import { ACP_PROTOCOL_VERSION } from '../generated/acp-protocol.generated'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { AcpSharedServerPool } from './acp-shared-server-pool'
import type { AcpSharedServerProcess } from './acp-shared-server-types'
import { antigravityIsolatedProfileDir } from '../../antigravity/antigravity-isolated-profile'

type ScriptedServer = { pid: number; agent: AcpScriptedAgent; process: AcpSharedServerProcess }

function createScriptedServer(pid: number): ScriptedServer {
  const agent = new AcpScriptedAgent()
  agent.on('initialize', (req) =>
    agent.reply(req, {
      protocolVersion: ACP_PROTOCOL_VERSION,
      agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } }
    })
  )
  agent.on('session/new', (req) => agent.reply(req, { sessionId: `sess-${pid}` }))
  agent.on('session/close', (req) => agent.reply(req, {}))
  const child = Object.assign(new EventEmitter(), {
    pid,
    stdout: agent.stdout,
    stdin: agent.stdin,
    stderr: new PassThrough()
  })
  const exitListeners = new Set<(exit: ProviderProcessExit) => void>()
  let rootVerdict: 'live' | 'exited' = 'live'
  let exitStatus: ProviderProcessExit | null = null
  const process: AcpSharedServerProcess = {
    child,
    get rootVerdict() {
      return rootVerdict
    },
    spawnAbsence: null,
    get lastCloseResult() {
      return rootVerdict === 'exited' ? { root: 'exited' as const, tree: 'exited' as const } : null
    },
    get exitStatus() {
      return exitStatus
    },
    stderrTail: () => '',
    onExit: (listener) => {
      if (exitStatus) {
        listener(exitStatus)
      } else {
        exitListeners.add(listener)
      }
    },
    close: async () => {
      if (rootVerdict !== 'exited') {
        rootVerdict = 'exited'
        exitStatus = { code: 0, signal: null, processless: false }
        agent.close()
        exitListeners.forEach((listener) => listener(exitStatus!))
      }
      return { root: 'exited', tree: 'exited' }
    }
  }
  return { pid, agent, process }
}

const dirs: string[] = []
afterEach(async () => {
  resetAgyDirectLoginRevisionForTesting()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

it('retires only matching accountKey or off-account shared servers, marks busy leases retired, and refreshes across switches', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-acp-account-retire-'))
  dirs.push(home)
  const spawned: ScriptedServer[] = []
  const pool = new AcpSharedServerPool({
    idleStopMs: 60_000,
    spawnProcess: (_launch: ProviderProcessLaunch) => {
      const entry = createScriptedServer(61_000 + spawned.length)
      spawned.push(entry)
      return entry.process
    }
  })
  pool.watchRetire(onAgySharedServersRetire)

  const openFor = (
    accountKey: string | undefined,
    extra: Partial<Parameters<AcpSharedServerPool['open']>[0]> = {}
  ) =>
    pool.open({
      agent: 'antigravity',
      dataDirectory: home,
      launch: { command: 'agy', args: ['acp'], cwd: home, env: { HOME: home } },
      options: {},
      ...(accountKey === undefined ? {} : { accountKey }),
      ...extra
    })

  // 1. Removing account A drains a busy lease on A (marking sharedServerRetired without killing it
  //    mid-turn, exiting immediately on close) while leaving B and API-key servers untouched.
  const busyA = await openFor('acct-a')
  const idleB = await openFor('acct-b')
  const apiKey = await openFor(undefined, {
    authSignature: JSON.stringify({ method: 'gemini-api-key' })
  })
  expect(await idleB.close()).toBe(true)
  expect(await apiKey.close()).toBe(true)

  expect(busyA.sharedServerLoginInvalidated).toBe(false)
  retireAgySharedServers({ accountKey: 'acct-a' })
  expect(busyA.sharedServerLoginInvalidated).toBe(true)
  expect(spawned[0]!.process.rootVerdict).toBe('live')
  expect(spawned[1]!.process.rootVerdict).toBe('live')
  expect(spawned[2]!.process.rootVerdict).toBe('live')
  expect(await busyA.close()).toBe(true)
  await vi.waitFor(() => expect(spawned[0]!.process.rootVerdict).toBe('exited'))

  // 2. Selecting B with exceptAccountKey retires '?' while preserving healthy B and API-key servers.
  const idleUnknown = await openFor('?')
  expect(await idleUnknown.close()).toBe(true)
  retireAgySharedServers({ exceptAccountKey: 'acct-b' })
  await vi.waitFor(() => expect(spawned[3]!.process.rootVerdict).toBe('exited'))
  expect(spawned[1]!.process.rootVerdict).toBe('live')
  expect(spawned[2]!.process.rootVerdict).toBe('live')

  // 3. A second switch arriving while refreshAccountKey is in flight re-refreshes to acct-c
  //    instead of attaching stale acct-b.
  let refreshCount = 0
  const secondSwitchGate = Promise.withResolvers<void>()
  const retried = openFor('acct-a', {
    refreshAccountKey: async () => {
      refreshCount += 1
      if (refreshCount === 1) {
        await secondSwitchGate.promise
        return 'acct-b'
      }
      return 'acct-c'
    },
    onServerSpawned: (server) => {
      if (server.spec.accountKey === 'acct-a') {
        retireAgySharedServers({ accountKey: 'acct-a' })
      }
    }
  })
  await vi.waitFor(() => expect(refreshCount).toBe(1))
  retireAgySharedServers({ exceptAccountKey: 'acct-c' })
  secondSwitchGate.resolve()
  const leaseC = await retried
  expect(refreshCount).toBe(2)
  expect(leaseC.pid).toBe(spawned[5]!.pid)
  expect(spawned[4]!.process.rootVerdict).toBe('exited')
  expect(await leaseC.close()).toBe(true)

  // 4. Refreshing to undefined (foreign store) must not fall back to the original saved accountKey.
  let sawForeignSpec = false
  const foreign = await openFor('acct-a', {
    refreshAccountKey: async () => undefined,
    onServerSpawned: (server) => {
      if (server.spec.accountKey === 'acct-a') {
        retireAgySharedServers({ accountKey: 'acct-a' })
      } else {
        sawForeignSpec = server.spec.accountKey === undefined
      }
    }
  })
  expect(sawForeignSpec).toBe(true)
  expect(await foreign.close()).toBe(true)
  await pool.closeAll()
})

it('runs isolated per-account profiles concurrently, spares them on host-shared retire, and applies refreshed launch env/args via refreshLaunch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-acp-isolated-pool-'))
  dirs.push(root)
  const spawned: { server: ScriptedServer; launch: ProviderProcessLaunch }[] = []
  const pool = new AcpSharedServerPool({
    idleStopMs: 60_000,
    spawnProcess: (launch: ProviderProcessLaunch) => {
      const server = createScriptedServer(62_000 + spawned.length)
      spawned.push({ server, launch })
      return server.process
    }
  })
  pool.watchRetire(onAgySharedServersRetire)

  const profileA = antigravityIsolatedProfileDir(root, 'acct-a')
  const profileB = antigravityIsolatedProfileDir(root, 'acct-b')

  // 1. Account A and Account B run concurrently on distinct isolated profiles and proxies.
  const leaseA = await pool.open({
    agent: 'antigravity',
    dataDirectory: root,
    accountKey: 'acct-a',
    launch: {
      command: 'agy',
      args: ['acp', '--gemini-dir', profileA, '--app-data-dir', 'antigravity-acp'],
      cwd: root,
      env: { HOME: root, HTTP_PROXY: 'http://10.0.0.1:8080', HTTPS_PROXY: 'http://10.0.0.1:8080' }
    },
    options: {}
  })
  const leaseB = await pool.open({
    agent: 'antigravity',
    dataDirectory: root,
    accountKey: 'acct-b',
    launch: {
      command: 'agy',
      args: ['acp', '--gemini-dir', profileB, '--app-data-dir', 'antigravity-acp'],
      cwd: root,
      env: { HOME: root, HTTP_PROXY: 'http://10.0.0.2:8080', HTTPS_PROXY: 'http://10.0.0.2:8080' }
    },
    options: {}
  })
  const legacyHost = await pool.open({
    agent: 'antigravity',
    dataDirectory: root,
    accountKey: 'acct-a',
    launch: {
      command: 'agy',
      args: ['acp'],
      cwd: root,
      env: { HOME: root }
    },
    options: {}
  })
  expect(leaseA.pid).not.toBe(leaseB.pid)
  expect(leaseA.pid).not.toBe(legacyHost.pid)
  expect(await legacyHost.close()).toBe(true)

  // 2. Retiring 'host-shared' stops ONLY the legacy ~/.gemini server and leaves BOTH isolated profiles live.
  retireAgySharedServers('host-shared')
  await vi.waitFor(() => expect(spawned[2]!.server.process.rootVerdict).toBe('exited'))
  expect(spawned[0]!.server.process.rootVerdict).toBe('live')
  expect(spawned[1]!.server.process.rootVerdict).toBe('live')
  expect(leaseA.sharedServerLoginInvalidated).toBe(false)
  expect(leaseB.sharedServerLoginInvalidated).toBe(false)

  // 3. Retiring { accountKey: 'acct-a' } (e.g. proxy update) drains A while leaving B completely live.
  retireAgySharedServers({ accountKey: 'acct-a' })
  expect(leaseA.sharedServerLoginInvalidated).toBe(true)
  expect(leaseB.sharedServerLoginInvalidated).toBe(false)
  expect(await leaseA.close()).toBe(true)
  await vi.waitFor(() => expect(spawned[0]!.server.process.rootVerdict).toBe('exited'))
  expect(spawned[1]!.server.process.rootVerdict).toBe('live')

  // 4. Mid-open retirement retries via refreshLaunch and spawns with the refreshed proxy env and args.
  const refreshedLease = await pool.open({
    agent: 'antigravity',
    dataDirectory: root,
    accountKey: 'acct-a',
    launch: {
      command: 'agy',
      args: ['acp', '--gemini-dir', profileA, '--app-data-dir', 'antigravity-acp'],
      cwd: root,
      env: { HOME: root, HTTP_PROXY: 'http://10.0.0.1:8080' }
    },
    refreshLaunch: async () => ({
      accountKey: 'acct-a',
      isolatedProfile: true,
      launch: {
        command: 'agy',
        args: ['acp', '--gemini-dir', profileA, '--app-data-dir', 'antigravity-acp'],
        cwd: root,
        env: { HOME: root, HTTP_PROXY: 'socks5h://10.0.0.9:1080' }
      }
    }),
    onServerSpawned: (server) => {
      if (server.spec.launch.env?.HTTP_PROXY === 'http://10.0.0.1:8080') {
        retireAgySharedServers({ accountKey: 'acct-a' })
      }
    },
    options: {}
  })
  expect(spawned.at(-1)!.launch.env?.HTTP_PROXY).toBe('socks5h://10.0.0.9:1080')
  expect(refreshedLease.pid).toBe(spawned.at(-1)!.server.pid)

  expect(await refreshedLease.close()).toBe(true)
  expect(await leaseB.close()).toBe(true)
  await pool.closeAll()
})
