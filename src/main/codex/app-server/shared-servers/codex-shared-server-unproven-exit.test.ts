import { afterEach, expect, it, vi } from 'vitest'
import {
  installProviderRelayRoute,
  installProviderRelayRunGate,
  KeptProviderRelayUnreachableError,
  providerRelayRunLiveness,
  setProviderRelayRunPlacement
} from '../../../provider-relay/app-provider-relays'
import { installProviderRelayRecords } from '../../../provider-relay/provider-relay-placed-records'
import { withLostProviderOutcome } from '../../../provider-process/provider-process-exit-status'
import { readProcessStartTimeMs } from '../../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { agentSessionRunPlacement } from '../../../../shared/agent-session/lifecycle/agent-session-run-placement'
import { createQueuedMessageTestRig } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION as SESSION } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  INSTANCE,
  daemon
} from '../../../native-chat/agent-session-wire/host/testing/provider-relay-kept-run.test-fixture'
import { codexConnectionOpener } from '../../structured/acquisition/codex-structured-connection-opener'
import type * as CodexRelay from '../codex-app-server-relay'
import { CodexSharedServerLease } from './codex-shared-server-lease'
import { CodexSharedServerPool } from './codex-shared-server-pool'
import {
  chat,
  fakeCodex,
  launch,
  startThread,
  withKnownVersion
} from './codex-shared-server-pool-fixture'

// No shared server is ever spawned under a daemon here: a regression that got that far fails.
vi.mock('../codex-app-server-relay', async (original) => ({
  ...(await original<typeof CodexRelay>()),
  openRelayedCodexAppServer: vi.fn(async () => {
    throw new Error('this test spawns no relayed app-server')
  })
}))

// A chat's part on a shared server ends, durably, only on an observed exit: a lost relay proves
// nothing, so the chat's next open still asks its daemon start (or proof) before any new server.

const rigs: { dispose: () => Promise<void> }[] = []
afterEach(async () => {
  installProviderRelayRoute(null)
  installProviderRelayRunGate(null)
  installProviderRelayRecords(null)
  await Promise.all(rigs.splice(0).map((rig) => rig.dispose()))
})

/** A chat on a shared server whose leaving is held in the process sweep, with a real record. */
async function leavingChat() {
  const sweep = Promise.withResolvers<boolean>()
  const sweepReached = Promise.withResolvers<void>()
  const { servers, pool } = fakeCodex('ends', 'exited', true, {
    sweep: async () => {
      sweepReached.resolve()
      return sweep.promise
    }
  })
  const conn = await pool.open(launch(), chat().handlers, { sessionId: SESSION, skillRoots: [] })
  if (!(conn instanceof CodexSharedServerLease)) {
    throw new Error('a pool connection is its lease')
  }
  await startThread(conn)
  // The chat's run placement as the process commit records it: this daemon start (alive) and lease.
  const startedAtMs = (await readProcessStartTimeMs(process.pid)) ?? 1
  setProviderRelayRunPlacement(SESSION, {
    kind: 'relayed',
    relayId: 'pool-relay',
    daemon: { instance: INSTANCE, pid: process.pid, startedAtMs },
    workload: conn.id
  })
  const rig = await createQueuedMessageTestRig({
    acquiredProcess: { pid: process.pid, processStartTimeMs: startedAtMs }
  })
  rigs.push(rig)
  const store = rig.store
  const partsEnded: Promise<unknown>[] = []
  installProviderRelayRecords({
    get: (id) => store.getRecord(id),
    list: () => store.listRecords(),
    endPooledRunPart: (id, part) => {
      const ended = store.updateRecord(id, { kind: 'pooled-run-part-ended', workload: part })
      partsEnded.push(ended)
      return ended
    }
  })
  const placement = () => agentSessionRunPlacement(store.getRecord(SESSION)!)
  expect(placement()).toMatchObject({ kind: 'relayed', workload: conn.id })
  const closed = conn.close()
  await sweepReached.promise
  return {
    store,
    workload: conn.id,
    placement,
    /** The server exits as `error` says, then the chat's release finishes and any write lands. */
    exitThenFinish: async (error?: Error) => {
      servers[0]!.crash(error)
      sweep.resolve(true)
      await closed
      await Promise.all(partsEnded)
    }
  }
}

it.skipIf(process.platform === 'win32')(
  "an observed exit of the server ends the leaving chat's part",
  async () => {
    const observed = await leavingChat()
    await observed.exitThenFinish()
    expect(observed.placement()?.kind).toBe('direct')
  }
)

it.skipIf(process.platform === 'win32')(
  "a lost one keeps the leaving chat's run, and its next open waits for that run's daemon",
  async () => {
    const lost = await leavingChat()
    await lost.exitThenFinish(
      withLostProviderOutcome(new Error('codex lost'), { outcomeLost: true })
    )
    expect(lost.placement()).toMatchObject({ kind: 'relayed', workload: lost.workload })

    // Its next open asks the run's daemon start, which can't answer while it still runs: no server.
    const busy = daemon(INSTANCE, () => 'busy')
    installProviderRelayRoute({
      current: async () => busy,
      all: async () => [busy],
      appVersion: 'test',
      idleStopMs: () => null
    })
    installProviderRelayRunGate(async (chatKey) => {
      const record = lost.store.getRecord(chatKey)
      return record ? providerRelayRunLiveness(record, { fresh: true }) : 'gone'
    })
    const pool = withKnownVersion(new CodexSharedServerPool(undefined, async () => true))
    const open = codexConnectionOpener(
      { sharedServers: () => true },
      SESSION,
      {},
      {},
      'linux',
      () => pool
    )
    const refused = await open(launch(), {}).then(
      () => null,
      (error: unknown) => error
    )
    expect(refused).toBeInstanceOf(KeptProviderRelayUnreachableError)
    expect(refused).toMatchObject({ chatKey: SESSION })
  }
)
