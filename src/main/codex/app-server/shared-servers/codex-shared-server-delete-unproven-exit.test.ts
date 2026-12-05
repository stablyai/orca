import { afterEach, expect, it, vi } from 'vitest'
import {
  installProviderRelayRoute,
  installProviderRelayRunGate,
  setProviderRelayRunPlacement
} from '../../../provider-relay/app-provider-relays'
import type { ProviderRelayRunLiveness } from '../../../provider-relay/app-provider-relays'
import { installProviderRelayRecords } from '../../../provider-relay/provider-relay-placed-records'
import {
  forgetListedProviderRelayChat,
  keptProviderRelay,
  rememberKeptProviderRelay
} from '../../../provider-relay/provider-relay-launch-inventory'
import { providerRelayRoute } from '../../../provider-relay/provider-relay-route'
import {
  EMPTY_RELAY_ATTACH,
  fakeProviderRelayChannel
} from '../../../provider-relay/fake-provider-relay-channel.test-fixture'
import { createQueuedMessageTestRig } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION as SESSION } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  chat as recordOf,
  relay as relayInfo,
  relayed as relayedPlacement
} from '../../../native-chat/agent-session-wire/host/testing/provider-relay-kept-run.test-fixture'
import { CodexSharedServer } from './codex-shared-server'
import { CodexSharedServerLease } from './codex-shared-server-lease'
import { codexPooledRunFromRecord, type CodexPooledRun } from './codex-shared-server-kept-runs'
import { stopUnopenedKeptCodexChat } from './codex-shared-server-writer-stop'
import { chat, launch, startThread } from './codex-shared-server-pool-fixture'
import {
  holdNextScriptedWrite,
  leaseOf,
  relayedPool,
  resetScriptedRelays,
  scriptedRelays,
  settleTurns
} from './codex-shared-server-relayed.test-fixture'

vi.mock('../codex-app-server-relay', async (original) =>
  (await import('./codex-shared-server-relayed.test-fixture')).withScriptedRelay(await original())
)

// Deleting a chat whose run is on a shared server: only an observed exit of that server proves the
// chat's work gone. A lost relay or a hand-back to its daemon proves nothing, so the delete refuses
// unless the run's daemon start answers for that same run.

const DAEMON = { instance: 'daemon-start', pid: 7, startedAtMs: 1 }
const RUN: CodexPooledRun = { relayId: 'pool-relay', workload: 'kept-workload', daemon: DAEMON }
const KEPT = { sessionId: SESSION, workload: RUN.workload, rootThreadIds: ['kept-root'] }
const HANDED_BACK = 'codex app-server handed back to its daemon'

const rigs: { dispose: () => Promise<void> }[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  installProviderRelayRoute(null)
  installProviderRelayRunGate(null)
  installProviderRelayRecords(null)
  forgetListedProviderRelayChat(SESSION)
  resetScriptedRelays()
  await Promise.all(rigs.splice(0).map((rig) => rig.dispose()))
})

/** A relayed shared server another chat runs on; with `placed`, the pool maps it by RUN's relay. */
async function relayedServer(
  placed = false,
  /** The process sweep a leaving chat's release waits on. */
  sweep: () => Promise<boolean> = async () => true
) {
  const pool = relayedPool(sweep)
  const first = leaseOf(
    await pool.open(launch(), chat().handlers, { sessionId: 'open-chat', skillRoots: [] })
  )
  if (!(first.host instanceof CodexSharedServer)) {
    throw new Error("the lease's host is not a shared server")
  }
  const server = first.host
  if (placed) {
    // The launch notes where its run lives; a chat joining the server takes that placement.
    setProviderRelayRunPlacement(server.relayed!.chatKey, { kind: 'relayed', ...RUN })
    await pool.open(launch(), chat().handlers, { sessionId: 'second-chat', skillRoots: [] })
  }
  return { pool, server, relay: scriptedRelays()[0]! }
}

type Relayed = Awaited<ReturnType<typeof relayedServer>>

/** The relay drops and its daemon never answers again: the server's exit is marked lost. */
async function loseRelay({ server, relay }: Relayed): Promise<void> {
  relay.channel.sink().disconnected(false)
  relay.connect.reject(new Error('the daemon is gone'))
  await vi.waitFor(() => expect(server.exited).toBe(true))
}

/** The pool's idle hand-back: the server goes back to its daemon, still running there. */
async function handBack({ server }: Relayed): Promise<void> {
  expect(await server.keep.handToDaemon(null)).toBe(true)
  server.exitedWith(new Error(HANDED_BACK))
}

/** Runs `remove` with the server ended by `end` while the delete's first subtree read is held. */
async function endDuringDelete<T>(
  relayed: Relayed,
  remove: () => Promise<T>,
  end: (relayed: Relayed) => Promise<void> = loseRelay
): Promise<T> {
  const read = Promise.withResolvers<void>()
  relayed.relay.heldWrites.set('thread/loaded/list', read)
  const chats = relayed.server.leases.size
  const removing = remove()
  // The delete's own lease joined the server; its subtree read then waits on `read`.
  await vi.waitFor(() => expect(relayed.server.leases.size).toBe(chats + 1))
  await settleTurns()
  await end(relayed)
  read.resolve()
  return removing
}

it.skipIf(process.platform === 'win32')(
  'a server lost with its relay before the delete proves no exit: the delete is refused',
  async () => {
    const relayed = await relayedServer()
    await loseRelay(relayed)
    expect(await stopUnopenedKeptCodexChat(relayed.server, KEPT)).toBe(false)
    expect(relayed.server.keep.endedChats.has(SESSION)).toBe(false)
  }
)

it.skipIf(process.platform === 'win32')(
  'a server handed back to its daemon proves no exit: the delete is refused',
  async () => {
    const relayed = await relayedServer()
    await handBack(relayed)
    expect(await stopUnopenedKeptCodexChat(relayed.server, KEPT)).toBe(false)
    expect(relayed.server.keep.endedChats.has(SESSION)).toBe(false)
  }
)

it.skipIf(process.platform === 'win32')(
  "a relay lost during the delete's release proves no exit, and no delete lease is left behind",
  async () => {
    const relayed = await relayedServer()
    const stopped = await endDuringDelete(relayed, () =>
      stopUnopenedKeptCodexChat(relayed.server, KEPT)
    )
    expect(stopped).toBe(false)
    expect(relayed.server.leases.size).toBe(0)
  }
)

it.skipIf(process.platform === 'win32')(
  "a hand-back during the delete's release proves no exit: the delete is refused",
  async () => {
    // The delete's reads answer; its release then waits in the process sweep while the server goes back.
    const sweep = Promise.withResolvers<boolean>()
    const sweeping = Promise.withResolvers<void>()
    const relayed = await relayedServer(false, async () => {
      sweeping.resolve()
      return sweep.promise
    })
    const stopping = stopUnopenedKeptCodexChat(relayed.server, KEPT)
    await sweeping.promise
    await handBack(relayed)
    sweep.resolve(true)
    expect(await stopping).toBe(false)
  }
)

it.skipIf(process.platform === 'win32')(
  "an observed exit of the server still proves the chat's work gone",
  async () => {
    const { server, relay } = await relayedServer()
    relay.channel.sink().exit({ code: 0, signal: null })
    await vi.waitFor(() => expect(server.exited).toBe(true))
    expect(await stopUnopenedKeptCodexChat(server, KEPT)).toBe(true)
  }
)

it.skipIf(process.platform === 'win32')(
  'a live server that proves the chat stopped still deletes it',
  async () => {
    const { server } = await relayedServer()
    expect(await stopUnopenedKeptCodexChat(server, KEPT)).toBe(true)
    expect(server.keep.endedChats.has(SESSION)).toBe(true)
  }
)

/** The kept chat's record names `recorded` as its pooled run, on a pool that maps RUN's server. */
async function keptChatOnPool(recorded: CodexPooledRun = RUN) {
  const relayed = await relayedServer(true)
  setProviderRelayRunPlacement(SESSION, { kind: 'relayed', ...recorded })
  // The record is the host's, made outside the route: its attach must not look for kept agents.
  const route = providerRelayRoute()
  installProviderRelayRoute(null)
  const rig = await createQueuedMessageTestRig()
  installProviderRelayRoute(route)
  rigs.push(rig)
  installProviderRelayRecords({
    get: (id) => rig.store.getRecord(id),
    list: () => rig.store.listRecords()
  })
  const asked: string[] = []
  const answers: ProviderRelayRunLiveness[] = []
  /** The run gate answers each ask with the next verdict (the last repeats). */
  const gate = (...verdicts: ProviderRelayRunLiveness[]) => {
    answers.splice(0, answers.length, ...verdicts)
    installProviderRelayRunGate(async (chatKey) => {
      asked.push(chatKey)
      return answers.length > 1 ? answers.shift()! : answers[0]!
    })
  }
  const remove = () =>
    relayed.pool.stopKeptChat({ sessionId: SESSION, run: RUN, rootThreadIds: KEPT.rootThreadIds })
  return { ...relayed, store: rig.store, asked, gate, remove }
}

type KeptChat = Awaited<ReturnType<typeof keptChatOnPool>>

/** The daemon lists the kept chat's relay (as the gate's 'kept' answer places it). */
function listKeptRelay(
  { server }: KeptChat,
  relayId = RUN.relayId,
  /** The start the row names; null for a row that names none. */
  daemonInstance: string | null = DAEMON.instance,
  exit: ReturnType<typeof relayInfo>['exit'] = null,
  /** The daemon start the relay's channel is connected to now (none when undefined). */
  channelInstance?: string
): void {
  const info = { ...relayInfo(relayId, exit), chatKey: server.relayed!.chatKey, pendingCount: 0 }
  const channel = fakeProviderRelayChannel({ attach: async () => EMPTY_RELAY_ATTACH }).channel
  if (channelInstance !== undefined) {
    Object.defineProperty(channel, 'daemonInstance', { get: () => channelInstance })
  }
  rememberKeptProviderRelay(SESSION, {
    channel,
    info,
    ...(daemonInstance === null ? {} : { daemonInstance })
  })
}

it.skipIf(process.platform === 'win32')(
  "after a lost relay the pool's delete asks the chat's daemon, refuses while it can't say, and a later delete asks again",
  async () => {
    const kept = await keptChatOnPool()
    kept.gate('unknown')
    expect(await endDuringDelete(kept, kept.remove)).toBe(false)
    expect(kept.asked).toEqual([SESSION])
    kept.gate('gone')
    expect(await kept.remove()).toBe(true)
  }
)

it.skipIf(process.platform === 'win32')(
  "after a lost relay the pool's delete proceeds once the daemon proves that run over",
  async () => {
    const kept = await keptChatOnPool()
    kept.gate('gone')
    expect(await endDuringDelete(kept, kept.remove)).toBe(true)
    expect(kept.asked).toEqual([SESSION])
  }
)

it.skipIf(process.platform === 'win32')(
  'with no run gate installed, the pool refuses to call a lost run over',
  async () => {
    const kept = await keptChatOnPool()
    expect(await endDuringDelete(kept, kept.remove)).toBe(false)
  }
)

it.skipIf(process.platform === 'win32').each([
  ['relay', { ...RUN, relayId: 'another-relay' }],
  ['workload', { ...RUN, workload: 'a-later-workload' }],
  ['daemon start', { ...RUN, daemon: { ...DAEMON, instance: 'another-start' } }],
  ['daemon pid', { ...RUN, daemon: { ...DAEMON, pid: 8 } }],
  ['daemon start time', { ...RUN, daemon: { ...DAEMON, startedAtMs: 2 } }]
])(
  "a daemon's 'gone' proves nothing once the record names another %s",
  async (_field, recorded) => {
    const kept = await keptChatOnPool(recorded)
    kept.gate('gone')
    expect(await endDuringDelete(kept, kept.remove)).toBe(false)
    // Refused before the gate: no answer was asked for a run the delete wasn't about.
    expect(kept.asked).toEqual([])
  }
)

it.skipIf(process.platform === 'win32').each([
  ['another relay', 'another-relay', DAEMON.instance],
  ['another daemon start', RUN.relayId, 'another-start']
])("a 'kept' answer listing %s reattaches nothing", async (_case, relayId, instance) => {
  const kept = await keptChatOnPool()
  kept.gate('kept')
  listKeptRelay(kept, relayId, instance)
  expect(await endDuringDelete(kept, kept.remove)).toBe(false)
  expect(scriptedRelays()).toHaveLength(1)
})

it.skipIf(process.platform === 'win32')(
  "a 'kept' row that names no daemon start, on a channel that names none either, reattaches nothing",
  async () => {
    const kept = await keptChatOnPool()
    kept.gate('kept')
    listKeptRelay(kept, RUN.relayId, null)
    const row = keptProviderRelay(SESSION)!
    expect([row.daemonInstance, row.channel.daemonInstance]).toEqual([undefined, undefined])
    expect(await endDuringDelete(kept, kept.remove)).toBe(false)
    expect(scriptedRelays()).toHaveLength(1)
  }
)

it.skipIf(process.platform === 'win32')(
  "a 'kept' row whose channel now answers for another daemon start (a restart) reattaches nothing",
  async () => {
    const kept = await keptChatOnPool()
    kept.gate('kept')
    listKeptRelay(kept, RUN.relayId, DAEMON.instance, null, 'restarted-start')
    expect(await endDuringDelete(kept, kept.remove)).toBe(false)
    expect(scriptedRelays()).toHaveLength(1)
  }
)

it.skipIf(process.platform === 'win32')(
  'a run its daemon still keeps is reattached, and the stop proven there lets the delete proceed',
  async () => {
    const kept = await keptChatOnPool()
    kept.gate('kept')
    listKeptRelay(kept)
    expect(await endDuringDelete(kept, kept.remove)).toBe(true)
    expect(scriptedRelays()).toHaveLength(2)
    expect(scriptedRelays()[1]!.requests).toContain('thread/loaded/list')
  }
)

it.skipIf(process.platform === 'win32')(
  'a reattached server lost too ends the delete refused, with no further attempt',
  async () => {
    const kept = await keptChatOnPool()
    kept.gate('kept')
    listKeptRelay(kept)
    const read = Promise.withResolvers<void>()
    holdNextScriptedWrite('thread/loaded/list', read)
    const removing = endDuringDelete(kept, kept.remove)
    await vi.waitFor(() => expect(scriptedRelays()).toHaveLength(2))
    const second = scriptedRelays()[1]!
    await settleTurns()
    second.channel.sink().disconnected(false)
    second.connect.reject(new Error('the daemon is gone again'))
    await vi.waitFor(() => expect(second.child.outcomeLost).toBe(true))
    read.resolve()
    expect(await removing).toBe(false)
    expect(scriptedRelays()).toHaveLength(2)
  }
)

it.skipIf(process.platform === 'win32')(
  'an ended relay of another run is refused before its settlement asks anything more',
  async () => {
    const kept = await keptChatOnPool()
    kept.gate('kept', 'gone')
    listKeptRelay(kept, 'another-relay', DAEMON.instance, { code: 0, signal: null })
    expect(await endDuringDelete(kept, kept.remove)).toBe(false)
    expect(kept.asked).toEqual([SESSION])
  }
)

it.skipIf(process.platform === 'win32')(
  "a proof that clears the chat's run while the daemon is asked refuses this delete, and the next skips it",
  async () => {
    const kept = await keptChatOnPool()
    installProviderRelayRunGate(async (chatKey) => {
      await kept.store.updateRecord(chatKey, {
        kind: 'pooled-run-part-ended',
        workload: RUN.workload
      })
      return 'gone'
    })
    expect(await endDuringDelete(kept, kept.remove)).toBe(false)
    expect(codexPooledRunFromRecord(kept.store.getRecord(SESSION)!)).toBeNull()
  }
)

it.skipIf(process.platform === 'win32')(
  'concurrent deletes of one chat join one proof, and so one daemon answer',
  async () => {
    const kept = await keptChatOnPool()
    kept.gate('unknown', 'gone')
    const both = await endDuringDelete(kept, () => Promise.all([kept.remove(), kept.remove()]))
    expect(both).toEqual([false, false])
  }
)

it.skipIf(process.platform === 'win32')(
  "deletes naming different runs of a chat don't share an answer",
  async () => {
    const kept = await keptChatOnPool()
    kept.gate('gone')
    const other = { ...RUN, workload: 'another-workload' }
    const both = await endDuringDelete(kept, () =>
      Promise.all([
        kept.remove(),
        kept.pool.stopKeptChat({ sessionId: SESSION, run: other, rootThreadIds: [] })
      ])
    )
    expect(both).toEqual([true, false])
  }
)

it.skipIf(process.platform === 'win32')(
  'a chat open on a server lost with its relay keeps its run, and no gate means no delete',
  async () => {
    const relayed = await relayedServer(true)
    const open = leaseOf(
      await relayed.pool.open(launch(), chat().handlers, { sessionId: SESSION, skillRoots: [] })
    )
    const thread = await startThread(open)
    const route = providerRelayRoute()
    installProviderRelayRoute(null)
    const rig = await createQueuedMessageTestRig()
    installProviderRelayRoute(route)
    rigs.push(rig)
    installProviderRelayRecords({
      get: (id) => rig.store.getRecord(id),
      list: () => rig.store.listRecords()
    })
    installProviderRelayRunGate(null)
    await loseRelay(relayed)
    const run = { ...RUN, workload: open.id }
    expect(
      await relayed.pool.stopKeptChat({ sessionId: SESSION, run, rootThreadIds: [thread] })
    ).toBe(false)
  }
)

it.skipIf(process.platform === 'win32')(
  "with the host's own gate, a lost run whose daemon start can't be asked is not deleted",
  async () => {
    // keptChatOnPool leaves the run gate the session host installed (it asks the run's daemon start).
    const kept = await keptChatOnPool()
    expect(await endDuringDelete(kept, kept.remove)).toBe(false)
  }
)

it.skipIf(process.platform === 'win32')(
  'a later run recorded while the daemon is asked (a newer fence) proves nothing about this one',
  async () => {
    const kept = await keptChatOnPool()
    const placement = (fence: number) => ({
      ...relayedPlacement(DAEMON.pid, process.pid, DAEMON.instance),
      fence,
      relayId: RUN.relayId,
      workload: RUN.workload
    })
    let record = { ...recordOf(placement(3)), sessionId: SESSION }
    installProviderRelayRecords({ get: () => record as never, list: () => [] })
    installProviderRelayRunGate(async () => {
      record = { ...recordOf(placement(4)), sessionId: SESSION }
      return 'gone'
    })
    expect(await endDuringDelete(kept, kept.remove)).toBe(false)
  }
)

it.skipIf(process.platform === 'win32')(
  "the matching run's ended relay is settled through its own nested ask, inside the delete's checks",
  async () => {
    const kept = await keptChatOnPool()
    kept.gate('kept', 'gone')
    listKeptRelay(kept, RUN.relayId, DAEMON.instance, { code: 0, signal: null })
    expect(await endDuringDelete(kept, kept.remove)).toBe(true)
    expect(kept.asked).toEqual([SESSION, SESSION])
  }
)

it.skipIf(process.platform === 'win32')(
  "an open is not held to the delete's rule: with no gate, a lost run's chat still opens",
  async () => {
    const kept = await keptChatOnPool()
    installProviderRelayRunGate(null)
    await loseRelay(kept)
    await expect(
      kept.pool.open(launch(), chat().handlers, { sessionId: SESSION, skillRoots: [] })
    ).resolves.toBeInstanceOf(CodexSharedServerLease)
  }
)
