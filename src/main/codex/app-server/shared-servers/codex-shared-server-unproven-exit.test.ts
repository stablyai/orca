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
import { CodexSharedServerPool } from './codex-shared-server-pool'
import {
  chat,
  fakeCodex,
  launch,
  startThread,
  withKnownVersion
} from './codex-shared-server-pool-fixture'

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
  const swept = vi.fn(async () => sweep.promise)
  const { servers, pool } = fakeCodex('ends', 'exited', true, { sweep: swept })
  const conn = await pool.open(launch(), chat().handlers, { sessionId: SESSION, skillRoots: [] })
  await startThread(conn)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a pool's connection is its lease
  const workload = (conn as unknown as { id: string }).id
  // The chat's run placement as the process commit records it: this daemon start (alive) and lease.
  const startedAtMs = (await readProcessStartTimeMs(process.pid)) ?? 1
  setProviderRelayRunPlacement(SESSION, {
    kind: 'relayed',
    relayId: 'pool-relay',
    daemon: { instance: INSTANCE, pid: process.pid, startedAtMs },
    workload
  })
  const rig = await createQueuedMessageTestRig()
  rigs.push(rig)
  const store = rig.store
  const partEnded = vi.fn((id: string, part: string) =>
    store.updateRecord(id, { kind: 'pooled-run-part-ended', workload: part })
  )
  installProviderRelayRecords({
    get: (id) => store.getRecord(id),
    list: () => store.listRecords(),
    endPooledRunPart: partEnded
  })
  const placement = () => agentSessionRunPlacement(store.getRecord(SESSION)!)
  expect(placement()).toMatchObject({ kind: 'relayed', workload })
  const closed = conn.close()
  await vi.waitFor(() => expect(swept).toHaveBeenCalled())
  return { server: servers[0]!, sweep, closed, placement, store, partEnded, workload }
}

it.skipIf(process.platform === 'win32')(
  "an observed exit ends the leaving chat's part; a lost one keeps its run for its daemon to answer",
  async () => {
    const observed = await leavingChat()
    observed.server.crash()
    observed.sweep.resolve(true)
    await observed.closed
    expect(observed.partEnded).toHaveBeenCalledWith(SESSION, observed.workload)
    await observed.partEnded.mock.results[0]!.value
    expect(observed.placement()?.kind).toBe('direct')
    await Promise.all(rigs.splice(0).map((rig) => rig.dispose()))

    const lost = await leavingChat()
    lost.server.crash(withLostProviderOutcome(new Error('codex lost'), { outcomeLost: true }))
    lost.sweep.resolve(true)
    await lost.closed
    expect(lost.partEnded).not.toHaveBeenCalled()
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
