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

const POOL_OPENED = 'a shared server was opened'

function opener(
  verdicts: ('unknown' | 'gone')[],
  pooled: boolean,
  platform: NodeJS.Platform = 'linux'
) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the opener reads only the record's run placement
  installProviderRelayRecords({ get: () => pooledRun as never, list: () => [] })
  installProviderRelayRunGate(async () => verdicts.shift() ?? 'gone')
  const pool = {
    open: async () => {
      throw new Error(POOL_OPENED)
    }
  }
  return codexConnectionOpener(
    { sharedServers: () => pooled },
    SESSION,
    {},
    {},
    platform,
    () => pool
  )
}

/** Opens the chat's app-server: the refusal or failure it ends with, or the connection (closed). */
async function openWith(open: ReturnType<typeof opener>): Promise<unknown> {
  return open(MISSING_CODEX, {}).then(
    async (connection) => {
      await connection.close()
      return connection
    },
    (error: unknown) => error
  )
}

afterEach(() => {
  installProviderRelayRoute(null)
  installProviderRelayRunGate(null)
  installProviderRelayRecords(null)
  takeProviderRelayFrontPin(SESSION)
  takeProviderRelayFrontRefused(SESSION)
})

it('a pooled chat whose last run may still run opens no shared server', async () => {
  const open = opener(['unknown'], true)
  expect(await openWith(open)).toBeInstanceOf(KeptProviderRelayUnreachableError)
})

it('a chat no longer pooled never falls back to the pool, before or after its run is over', async () => {
  const open = opener(['unknown', 'gone'], false)
  expect(await openWith(open)).toBeInstanceOf(KeptProviderRelayUnreachableError)
  // Proven gone: it starts its own app-server (here a missing command), never a pooled one.
  const started = await openWith(open)
  expect(started).not.toBeInstanceOf(KeptProviderRelayUnreachableError)
  expect(started).not.toMatchObject({ message: POOL_OPENED })
})

it("a launch given a daemon start's front still refuses to run outside it", async () => {
  pinProviderRelayFront(SESSION, 'start-a')
  const open = opener(['gone'], true)
  expect(await openWith(open)).toMatchObject({ message: 'agent_tool_front_moved' })
})

it('Windows starts its own app-server, never held by a relayed run it cannot reach', async () => {
  const started = await openWith(opener(['unknown'], true, 'win32'))
  expect(started).not.toBeInstanceOf(KeptProviderRelayUnreachableError)
  expect(started).not.toMatchObject({ message: POOL_OPENED })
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
    expect(await openWith(opener(['unknown'], true))).toMatchObject({ message: POOL_OPENED })
  }
)
