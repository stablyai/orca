import { afterEach, expect, it, vi } from 'vitest'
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
import { spawnCodexAppServerConnection } from '../../app-server/codex-app-server-connection'
import { codexConnectionOpener } from './codex-structured-connection-opener'

// With no route to a daemon, the sharing setting alone picks how a chat opens, and the proof that
// its last relayed run is over is asked once, on whichever path that is.

const SESSION = 'codex-chat'
const MISSING_CODEX = { command: 'orca-test-no-such-codex', args: [], cwd: process.cwd() }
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

function scenario(verdicts: ('unknown' | 'gone')[], pooled: boolean, platform = 'linux') {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the opener reads only placement fields
  installProviderRelayRecords({ get: () => pooledRun as never, list: () => [] })
  const gate = vi.fn(async () => verdicts.shift() ?? 'gone')
  installProviderRelayRunGate(gate)
  const pool = {
    open: vi.fn(async () => {
      throw new Error('pool opened')
    })
  }
  const open = codexConnectionOpener(
    { sharedServers: () => pooled },
    SESSION,
    {},
    {},
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test platform name
    platform as NodeJS.Platform,
    () => pool
  )
  return { open, gate, pool }
}

afterEach(() => {
  installProviderRelayRoute(null)
  installProviderRelayRunGate(null)
  installProviderRelayRecords(null)
  takeProviderRelayFrontPin(SESSION)
  takeProviderRelayFrontRefused(SESSION)
})

it('a pooled chat whose last run may still run opens no shared server', async () => {
  const { open, gate, pool } = scenario(['unknown'], true)
  await expect(open(MISSING_CODEX, {})).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
  expect(gate).toHaveBeenCalledTimes(1)
  expect(pool.open).not.toHaveBeenCalled()
})

it('a chat no longer pooled never falls back to the pool, and asks once per open', async () => {
  const { open, gate, pool } = scenario(['unknown', 'gone'], false)
  await expect(open(MISSING_CODEX, {})).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
  expect(gate).toHaveBeenCalledTimes(1)
  // Proven gone: it starts its own app-server (here a missing command), never a pooled one.
  const started = await open(MISSING_CODEX, {}).then(
    async (connection) => {
      await connection.close()
      return connection
    },
    (error: unknown) => error
  )
  expect(started).not.toBeInstanceOf(KeptProviderRelayUnreachableError)
  expect(gate).toHaveBeenCalledTimes(2)
  expect(pool.open).not.toHaveBeenCalled()
})

it("a launch given a daemon start's front still refuses to run outside it", async () => {
  pinProviderRelayFront(SESSION, 'start-a')
  const { open, pool } = scenario(['gone'], true)
  await expect(open(MISSING_CODEX, {})).rejects.toThrow('agent_tool_front_moved')
  expect(pool.open).not.toHaveBeenCalled()
})

it('Windows launches its own app-server without asking', () => {
  const { open, gate } = scenario([], true, 'win32')
  expect(open).toBe(spawnCodexAppServerConnection)
  expect(gate).not.toHaveBeenCalled()
})

it.skipIf(process.platform === 'win32')(
  'with a route, a kept pooled run is still left to its daemon start',
  async () => {
    installProviderRelayRoute({
      current: async () => null,
      all: async () => [],
      appVersion: 'test',
      idleStopMs: () => null
    })
    const { open, gate, pool } = scenario([], true)
    await expect(open(MISSING_CODEX, {})).rejects.toThrow('pool opened')
    expect(gate).not.toHaveBeenCalled()
    expect(pool.open).toHaveBeenCalledTimes(1)
  }
)
