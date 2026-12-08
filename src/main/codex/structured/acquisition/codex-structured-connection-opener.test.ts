import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  installProviderRelayRoute,
  installProviderRelayRunGate,
  KeptProviderRelayUnreachableError
} from '../../../provider-relay/app-provider-relays'
import { installProviderRelayRecords } from '../../../provider-relay/provider-relay-placed-records'
import {
  pinProviderRelayFront,
  takeProviderRelayFrontPin,
  takeProviderRelayFrontRefused
} from '../../../provider-relay/provider-relay-front-pins'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { codexConnectionOpener, opensSharedCodexServer } from './codex-structured-connection-opener'

// With no route to a daemon, the sharing setting alone picks how a chat opens, and the proof that
// its last relayed run is over is asked once, on whichever path that is.

const SESSION = 'codex-chat'
const folders: string[] = []
// A pooled run's placement: its shared server under a daemon start, and this chat's lease tag.
const pooledRun = {
  sessionId: SESSION,
  provider: 'codex',
  location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
  lastRunPlacement: {
    fence: 2,
    kind: 'relayed',
    relayId: 'pool-relay',
    daemon: { instance: 'start-a', pid: 7, startedAtMs: 1 },
    agent: { hostId: LOCAL_EXECUTION_HOST_ID, pid: 8, processStartTimeMs: 1, spawnToken: 't' },
    workload: 'lease-1'
  }
}

const POOL_OPENED = 'a shared server was opened'
/** How often the run gate was asked since the last `opener`. */
let gateAsks = 0

function opener(
  verdicts: ('unknown' | 'gone')[],
  pooled: boolean,
  platform: NodeJS.Platform = 'linux',
  launch: Parameters<typeof codexConnectionOpener>[2] = {}
) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the opener reads only the record's run placement
  installProviderRelayRecords({ get: () => pooledRun as never, list: () => [] })
  gateAsks = 0
  installProviderRelayRunGate(async () => {
    gateAsks += 1
    const verdict = verdicts.shift()
    if (!verdict) {
      throw new Error('the run gate was asked more often than this open allows')
    }
    return verdict
  })
  const pool = {
    open: async () => {
      throw new Error(POOL_OPENED)
    }
  }
  return codexConnectionOpener(
    { sharedServers: () => pooled },
    SESSION,
    launch,
    {},
    platform,
    () => pool
  )
}

/**
 * Opens the chat's app-server with its own launch: a process that leaves a mark and exits.
 * `started` is whether that launch ran; `outcome` is the refusal or failure, or the connection.
 */
async function openWith(
  open: ReturnType<typeof opener>
): Promise<{ started: boolean; outcome: unknown }> {
  const folder = mkdtempSync(join(tmpdir(), 'orca-codex-own-launch-'))
  folders.push(folder)
  const mark = join(folder, 'started')
  const ownLaunch = {
    command: process.execPath,
    args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(mark)}, '')`],
    cwd: folder
  }
  const outcome = await open(ownLaunch, {}).then(
    async (connection) => {
      // Its close waits for the process to exit, so its mark is down by then.
      await connection.close()
      return connection
    },
    (error: unknown) => error
  )
  return { started: existsSync(mark), outcome }
}

afterEach(() => {
  installProviderRelayRoute(null)
  installProviderRelayRunGate(null)
  installProviderRelayRecords(null)
  takeProviderRelayFrontPin(SESSION)
  takeProviderRelayFrontRefused(SESSION)
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

it('a pooled chat whose last run may still run opens no shared server', async () => {
  const open = opener(['unknown'], true)
  const { started, outcome } = await openWith(open)
  expect(outcome).toBeInstanceOf(KeptProviderRelayUnreachableError)
  expect(started).toBe(false)
  expect(gateAsks).toBe(1)
})

it('a chat no longer pooled never falls back to the pool, before or after its run is over', async () => {
  const open = opener(['unknown', 'gone'], false)
  const refused = await openWith(open)
  expect(refused.outcome).toBeInstanceOf(KeptProviderRelayUnreachableError)
  expect(refused.started).toBe(false)
  expect(gateAsks).toBe(1)
  // Proven gone: its own app-server launch runs, and it gets that app-server's connection.
  const opened = await openWith(open)
  expect(opened.started).toBe(true)
  expect(opened.outcome).toMatchObject({ closed: true, closeResult: { root: 'exited' } })
  expect(gateAsks).toBe(2)
})

it("a launch given a daemon start's front still refuses to run outside it", async () => {
  pinProviderRelayFront(SESSION, 'start-a')
  const open = opener(['gone'], true)
  const { started, outcome } = await openWith(open)
  expect(outcome).toMatchObject({ message: 'agent_tool_front_moved' })
  expect(started).toBe(false)
  expect(gateAsks).toBe(1)
})

it('Windows never shares a server: its own launch waits for the last run, then runs', async () => {
  const open = opener(['unknown', 'gone'], true, 'win32')
  const refused = await openWith(open)
  expect(refused.outcome).toBeInstanceOf(KeptProviderRelayUnreachableError)
  expect(refused.started).toBe(false)
  expect(gateAsks).toBe(1)
  const opened = await openWith(open)
  expect(opened.started).toBe(true)
  expect(opened.outcome).toMatchObject({ closed: true, closeResult: { root: 'exited' } })
  expect(gateAsks).toBe(2)
})

it.skipIf(process.platform === 'win32')(
  'with a route, a kept pooled run is still left to its shared server',
  async () => {
    installProviderRelayRoute({
      current: async () => null,
      all: async () => [],
      appVersion: 'test',
      idleStopMs: () => null
    })
    // The gate is the pool's to ask there; the opener goes straight to the pool.
    const { started, outcome } = await openWith(opener(['unknown'], true))
    expect(outcome).toMatchObject({ message: POOL_OPENED })
    expect(started).toBe(false)
    expect(gateAsks).toBe(0)
  }
)

it.skipIf(process.platform === 'win32')(
  'with a route, a --readonly launch never rejoins a kept pooled run and runs its own once it is gone',
  async () => {
    installProviderRelayRoute({
      current: async () => null,
      all: async () => [],
      appVersion: 'test',
      idleStopMs: () => null
    })
    const open = opener(['unknown', 'gone', 'gone'], false, 'linux', {
      readOnly: 'worker-readonly',
      customCommand: true
    })
    expect(opensSharedCodexServer(open)).toBe(false)
    const refused = await openWith(open)
    expect(refused.outcome).toBeInstanceOf(Error)
    expect(refused.outcome).not.toMatchObject({ message: POOL_OPENED })
    expect(refused.started).toBe(false)
    const opened = await openWith(open)
    expect(opened.started).toBe(true)
  }
)
