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

  // 5. Account retirement leaves authRetired false, and a later 'auth' retirement marks an already-draining server.
  const draining = await openFor('acct-a')
  retireAgySharedServers({ accountKey: 'acct-a' })
  expect(draining.sharedServerLoginInvalidated).toBe(true)
  expect(draining.sharedServerAuthRetired).toBe(false)
  retireAgySharedServers('auth')
  expect(draining.sharedServerAuthRetired).toBe(true)
  expect(await draining.close()).toBe(true)

  // 6. Automatic preserveLive keeps an already-bound healthy server serving its next request on A
  //    while new acquisitions immediately route to B, and a later manual switch still invalidates A.
  const healthyA = await openFor('acct-a')
  const serverA = spawned.at(-1)!
  let promptCallsOnA = 0
  serverA.agent.on('session/prompt', (req) => {
    promptCallsOnA += 1
    serverA.agent.reply(req, { stopReason: 'end_turn' })
  })
  await healthyA.start({ cwd: home, mcpServers: [] })
  retireAgySharedServers({ exceptAccountKey: 'acct-b', preserveLive: true })
  expect(healthyA.sharedServerLoginInvalidated).toBe(false)
  expect(serverA.process.rootVerdict).toBe('live')

  const freshB = await openFor('acct-b')
  expect(freshB.pid).not.toBe(healthyA.pid)
  expect(await healthyA.prompt([{ type: 'text', text: 'next turn on A' }])).toEqual({
    stopReason: 'end_turn'
  })
  expect(promptCallsOnA).toBe(1)

  retireAgySharedServers({ exceptAccountKey: 'acct-c' })
  expect(healthyA.sharedServerLoginInvalidated).toBe(true)
  expect(await freshB.close()).toBe(true)
  expect(await healthyA.close()).toBe(true)
  await vi.waitFor(() => expect(serverA.process.rootVerdict).toBe('exited'))
  await pool.closeAll()
})
