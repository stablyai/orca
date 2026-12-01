import { afterEach, expect, it, vi } from 'vitest'
import {
  beginProviderRelayQuit,
  installProviderRelayRoute,
  installProviderRelayRunGate,
  KeptProviderRelayUnreachableError,
  providerRelayRunLiveness,
  setProviderRelayRunPlacement
} from '../../../provider-relay/app-provider-relays'
import { installProviderRelayRecords } from '../../../provider-relay/provider-relay-placed-records'
import { providerRelayRoute } from '../../../provider-relay/provider-relay-route'
import { providerOutcomeLost } from '../../../provider-process/provider-process-exit-status'
import { readProcessStartTimeMs } from '../../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { agentSessionRunPlacement } from '../../../../shared/agent-session/lifecycle/agent-session-run-placement'
import { createQueuedMessageTestRig } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION as SESSION } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  INSTANCE,
  daemon
} from '../../../native-chat/agent-session-wire/host/testing/provider-relay-kept-run.test-fixture'
import { codexConnectionOpener } from '../../structured/acquisition/codex-structured-connection-opener'
import type { CodexSharedServerLease } from './codex-shared-server-lease'
import { CodexSharedServer } from './codex-shared-server'
import { CodexSharedServerPool } from './codex-shared-server-pool'
import { chat, launch, startThread, withKnownVersion } from './codex-shared-server-pool-fixture'
import {
  relayedPool,
  resetScriptedRelays,
  scriptedRelays,
  settleTurns
} from './codex-shared-server-relayed.test-fixture'

vi.mock('../codex-app-server-relay', async (original) =>
  (await import('./codex-shared-server-relayed.test-fixture')).withScriptedRelay(await original())
)

// Quit hands a shared server to its daemon with chats still on it. An exit its connection
// reports from then on is no observation of the server, so a chat still leaving it keeps its run.

const rigs: { dispose: () => Promise<void> }[] = []
afterEach(async () => {
  installProviderRelayRoute(null)
  installProviderRelayRunGate(null)
  installProviderRelayRecords(null)
  resetScriptedRelays()
  vi.restoreAllMocks()
  await Promise.all(rigs.splice(0).map((rig) => rig.dispose()))
})

/** Chat A leaving (held in the process sweep), chat B still open, on one relayed server. */
async function quittingWithLeavingChat() {
  const sweepA = Promise.withResolvers<boolean>()
  let leaseA = ''
  const swept = vi.fn(async (leaseId: string) => (leaseId === leaseA ? sweepA.promise : true))
  const pool = relayedPool(swept)
  const exits = vi.spyOn(CodexSharedServer.prototype, 'exitedWith')
  const connA = await pool.open(launch(), chat().handlers, { sessionId: SESSION, skillRoots: [] })
  const connB = await pool.open(launch(), chat().handlers, { sessionId: 'chat-b', skillRoots: [] })
  await startThread(connA)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a pool's connection is its lease
  leaseA = (connA as unknown as CodexSharedServerLease).id
  // The run's daemon start still runs (this process), so only its own word could end the run.
  const startedAtMs = (await readProcessStartTimeMs(process.pid)) ?? 1
  setProviderRelayRunPlacement(SESSION, {
    kind: 'relayed',
    relayId: 'pool-relay',
    daemon: { instance: INSTANCE, pid: process.pid, startedAtMs },
    workload: leaseA
  })
  const route = providerRelayRoute()
  installProviderRelayRoute(null)
  const rig = await createQueuedMessageTestRig()
  rigs.push(rig)
  installProviderRelayRoute(route)
  const partEnded = vi.fn(async (id: string, part: string) => {
    if (id === SESSION) {
      await rig.store.updateRecord(id, { kind: 'pooled-run-part-ended', workload: part })
    }
  })
  installProviderRelayRecords({
    get: (id) => rig.store.getRecord(id),
    list: () => rig.store.listRecords(),
    endPooledRunPart: partEnded
  })
  const closedA = connA.close()
  await vi.waitFor(() => expect(swept).toHaveBeenCalledWith(leaseA))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pool's one server
  const server = (pool as unknown as { servers: Map<string, CodexSharedServer[]> }).servers
    .values()
    .next().value![0]!
  return {
    relay: scriptedRelays()[0]!,
    server,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a pool's connection is its lease
    leaseB: connB as unknown as CodexSharedServerLease,
    exits,
    partEnded,
    leaseA,
    store: rig.store,
    finishRelease: async () => {
      sweepA.resolve(true)
      await closedA
      await Promise.all(partEnded.mock.results.map((result) => result.value))
    },
    placement: () => agentSessionRunPlacement(rig.store.getRecord(SESSION)!)
  }
}

it.skipIf(process.platform === 'win32')(
  "an observed exit before quit ends the leaving chat's part",
  async () => {
    const chat = await quittingWithLeavingChat()
    chat.relay.channel.sink().exit({ code: 0, signal: null })
    await vi.waitFor(() => expect(chat.exits).toHaveBeenCalled())
    await chat.finishRelease()
    expect(chat.partEnded).toHaveBeenCalledWith(SESSION, chat.leaseA)
    expect(chat.placement()?.kind).toBe('direct')
  }
)

it.skipIf(process.platform === 'win32')(
  "a write failing once quit handed the server off keeps the leaving chat's run, and its next open waits",
  async () => {
    const chat = await quittingWithLeavingChat()
    // Quit reads the server's open work before handing it off; its last read is answered late.
    const lastRead = Promise.withResolvers<void>()
    let reads = 0
    chat.relay.replyAfter = (method) =>
      method === 'thread/loaded/list' && ++reads === 2 ? lastRead.promise : undefined
    beginProviderRelayQuit()
    const handing = chat.server.keep.detachForQuit(chat.leaseB)
    await vi.waitFor(() => expect(reads).toBe(2))
    // A write enters while the server is still attached, and is still in flight at the hand-off.
    const write = Promise.withResolvers<void>()
    chat.relay.heldWrites.set('thread/read', write)
    const read = chat.server.physicalConnection!.request(
      'thread/read',
      { threadId: 't' },
      { timeoutMs: null }
    )
    read.catch(() => {})
    await settleTurns()
    lastRead.resolve()
    await handing
    await vi.waitFor(() => expect(chat.relay.child.handedOff).toBe(true))
    // The detach waits on that write; it fails only now.
    write.reject(new Error('the relay stream closed'))
    await vi.waitFor(() => expect(chat.exits).toHaveBeenCalled())
    // The first exit the server hears is unmarked, and no hand-back to its daemon is under way.
    expect(providerOutcomeLost(chat.exits.mock.calls[0]![0])).toBe(false)
    expect(chat.server.keep.toDaemon).toBe(false)
    await chat.finishRelease()
    expect(chat.partEnded).not.toHaveBeenCalledWith(SESSION, expect.anything())
    expect(chat.placement()).toMatchObject({ kind: 'relayed', workload: chat.leaseA })

    // The chat's next open asks the run's daemon start, which can't answer: nothing is opened.
    const busy = daemon(INSTANCE, () => 'busy')
    installProviderRelayRoute({
      current: async () => busy,
      all: async () => [busy],
      appVersion: 'test',
      idleStopMs: () => null
    })
    installProviderRelayRunGate(async (chatKey) => {
      const record = chat.store.getRecord(chatKey)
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
