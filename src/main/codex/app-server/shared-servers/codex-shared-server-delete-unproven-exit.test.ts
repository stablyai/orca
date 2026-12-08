import { afterEach, expect, it, vi } from 'vitest'
import {
  KeptProviderRelayEndedError,
  installProviderRelayRoute,
  installProviderRelayRunGate,
  setProviderRelayRunPlacement
} from '../../../provider-relay/app-provider-relays'
import type { ProviderRelayRunLiveness } from '../../../provider-relay/app-provider-relays'
import {
  installProviderRelayRecords,
  providerRelayPlacedRunOf
} from '../../../provider-relay/provider-relay-placed-records'
import {
  forgetListedProviderRelayChat,
  keptProviderRelay,
  listProviderRelayInstance,
  rememberKeptProviderRelay
} from '../../../provider-relay/provider-relay-launch-inventory'
import { providerRelayRoute } from '../../../provider-relay/provider-relay-route'
import { providerRelayRunGateInstalled } from '../../../provider-relay/provider-relay-run-liveness'
import {
  EMPTY_RELAY_ATTACH,
  fakeProviderRelayChannel
} from '../../../provider-relay/fake-provider-relay-channel.test-fixture'
import { createQueuedMessageTestRig } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION as SESSION } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  daemon as scriptedDaemon,
  relay as relayInfo,
  relayed as relayedPlacement
} from '../../../native-chat/agent-session-wire/host/testing/provider-relay-kept-run.test-fixture'
import { BOT_TOOLS_TOKEN_ENV } from '../../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import * as leaseProcessScan from './codex-shared-lease-process-scan'
import { CodexSharedServer } from './codex-shared-server'
import { CodexSharedServerLease } from './codex-shared-server-lease'
import { codexPooledRunFromRecord, type CodexPooledRun } from './codex-shared-server-kept-runs'
import { stopListedDedicatedProviderRelay } from '../../../provider-relay/provider-relay-chat-drop'
import {
  beginProviderRelayRunAsk,
  forgetProviderRelayRunVerdict,
  noteProviderRelayRunVerdict,
  providerRelayRunUnknown
} from '../../../provider-relay/provider-relay-run-verdicts'
import {
  forgetKeptSharedToolChat,
  restoreKeptSharedToolCaller,
  sharedToolProcessCaller
} from '../../../runtime/agent-session/environment/shared-tool-process-callers'
import { CODEX_SHARED_RELAY_AGENT } from './codex-shared-server-relay'
import * as processIdentity from '../../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { stopUnopenedKeptCodexChat } from './codex-shared-server-writer-stop'
import { chat, launch, startThread } from './codex-shared-server-pool-fixture'
import { sharedCodexServerPool, type CodexSharedServerPool } from './codex-shared-server-pool'
import {
  failNextScriptedOpen,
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
const RUN: CodexPooledRun = { relayId: 'relay-1', workload: 'kept-workload', daemon: DAEMON }
const KEPT = { sessionId: SESSION, workload: RUN.workload, rootThreadIds: ['kept-root'] }
const HANDED_BACK = 'codex app-server handed back to its daemon'

const rigs: { dispose: () => Promise<void> }[] = []
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  installProviderRelayRoute(null)
  installProviderRelayRunGate(null)
  installProviderRelayRecords(null)
  forgetListedProviderRelayChat(SESSION)
  forgetProviderRelayRunVerdict(SESSION)
  forgetKeptSharedToolChat(SESSION)
  resetScriptedRelays()
  await Promise.all(rigs.splice(0).map((rig) => rig.dispose()))
})

/** A relayed shared server another chat runs on; with `placed`, the pool maps it by RUN's relay. */
async function relayedServer(
  placed = false,
  /** The process sweep a leaving chat's release waits on. */
  sweep: () => Promise<boolean> = async () => true,
  singleton?: CodexSharedServerPool
) {
  const pool = relayedPool(sweep, singleton)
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
    await relayed.server.afterReap()
    expect(relayed.server.workloadVerdict()).toBe('unverifiable')
    expect(await stopUnopenedKeptCodexChat(relayed.server, KEPT)).toBe(false)
    expect(relayed.server.keep.endedChats.has(SESSION)).toBe(false)
  }
)

it.skipIf(process.platform === 'win32')(
  'a server handed back to its daemon proves no exit: the delete is refused',
  async () => {
    const relayed = await relayedServer()
    await handBack(relayed)
    await relayed.server.afterReap()
    expect(relayed.server.workloadVerdict()).toBe('unverifiable')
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

/** The kept chat's record names `recorded` as its pooled run, on a pool that maps RUN's server;
 *  `remove` deletes the chat's run `deleting`. */
async function keptChatOnPool(
  recorded: CodexPooledRun = RUN,
  deleting: CodexPooledRun = RUN,
  singleton?: CodexSharedServerPool
) {
  const relayed = await relayedServer(true, undefined, singleton)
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
    relayed.pool.stopKeptChat({
      sessionId: SESSION,
      run: deleting,
      rootThreadIds: KEPT.rootThreadIds
    })
  return { ...relayed, host: rig.host, store: rig.store, asked, gate, remove }
}

type KeptChat = Awaited<ReturnType<typeof keptChatOnPool>>

/** The daemon lists the kept chat's relay (as the gate's 'kept' answer places it). */
function listKeptRelay(
  { server }: KeptChat,
  relayId = RUN.relayId,
  /** The start the row names; null for a row that names none. */
  daemonInstance: string | null = DAEMON.instance,
  overrides: Partial<ReturnType<typeof relayInfo>> = {},
  /** The daemon start the relay's channel answers for now: by default the row's, as when connected. */
  channelInstance: string | null = daemonInstance
) {
  const info = {
    ...relayInfo(relayId),
    chatKey: server.relayed!.chatKey,
    pendingCount: 0,
    ...overrides
  }
  const channel = fakeProviderRelayChannel({ attach: async () => EMPTY_RELAY_ATTACH }).channel
  const close = vi.spyOn(channel, 'close')
  Object.defineProperty(channel, 'daemonInstance', {
    configurable: true,
    get: () => channelInstance
  })
  rememberKeptProviderRelay(SESSION, {
    channel,
    info,
    ...(daemonInstance === null ? {} : { daemonInstance })
  })
  return close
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
    // Not even the session host's own gate: none at all.
    installProviderRelayRunGate(null)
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
    expect(await kept.remove()).toBe(false)
    // Refused before the gate, and before any stop: nothing was asked about a run not being deleted.
    expect(kept.asked).toEqual([])
    expect(kept.relay.requests).not.toContain('thread/loaded/list')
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
    expect([row.daemonInstance, row.channel.daemonInstance]).toEqual([undefined, null])
    expect(await endDuringDelete(kept, kept.remove)).toBe(false)
    expect(scriptedRelays()).toHaveLength(1)
  }
)

it.skipIf(process.platform === 'win32')(
  "a 'kept' row whose channel now answers for another daemon start (a restart) reattaches nothing",
  async () => {
    const kept = await keptChatOnPool()
    kept.gate('kept')
    listKeptRelay(kept, RUN.relayId, DAEMON.instance, {}, 'restarted-start')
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
  'refuses deletion when delivery stops before a kept reattach reports an ended relay',
  async () => {
    const kept = await keptChatOnPool()
    kept.gate('kept')
    listKeptRelay(kept)
    await loseRelay(kept)

    const reattaching = Promise.withResolvers<string | undefined>()
    const completion = Promise.withResolvers<Error>()
    failNextScriptedOpen((relay) => {
      reattaching.resolve(relay.attach?.info.relayId)
      return completion.promise
    })
    const removing = kept.remove()
    const relayId = await reattaching.promise
    kept.host.stopDelivery()
    completion.resolve(new KeptProviderRelayEndedError(SESSION))

    expect(relayId).toBe(RUN.relayId)
    expect(providerRelayRunGateInstalled()).toBe(false)
    expect(await removing).toBe(false)
    expect(kept.asked).toEqual([SESSION])
  }
)

it.skipIf(process.platform === 'win32')(
  'refuses deletion when a kept reattach reports exit but only the daemon and server PIDs are gone',
  async () => {
    const kept = await keptChatOnPool()
    let daemonAnswers = true
    const { requests } = useListedDaemon(() =>
      daemonAnswers
        ? [
            {
              ...relayInfo(RUN.relayId),
              chatKey: kept.server.relayed!.chatKey,
              agent: CODEX_SHARED_RELAY_AGENT
            }
          ]
        : 'busy'
    )
    await loseRelay(kept)

    const reattaching = Promise.withResolvers<string | undefined>()
    const completion = Promise.withResolvers<Error>()
    failNextScriptedOpen((relay) => {
      reattaching.resolve(relay.attach?.info.relayId)
      return completion.promise
    })
    const removing = kept.remove()
    expect(await reattaching.promise).toBe(RUN.relayId)
    daemonAnswers = false
    vi.spyOn(processIdentity, 'probeAgentSessionProcessIdentity').mockResolvedValue({
      outcome: 'pid-absent'
    })
    completion.resolve(new KeptProviderRelayEndedError(SESSION))

    expect(await removing).toBe(false)
    expect(requests).toEqual(['relayList', 'relayList'])
  }
)

it.skipIf(process.platform === 'win32')(
  'an ended relay of another run is refused before its settlement asks anything more',
  async () => {
    const kept = await keptChatOnPool()
    kept.gate('kept', 'gone')
    listKeptRelay(kept, 'another-relay', DAEMON.instance, { exit: { code: 0, signal: null } })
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
    // The run's daemon start is this live process, which no listing answers for: nothing proves it gone.
    const startedAtMs = (await processIdentity.readProcessStartTimeMs(process.pid)) ?? 1
    const live = { ...RUN, daemon: { ...DAEMON, pid: process.pid, startedAtMs } }
    // keptChatOnPool leaves the run gate the session host installed.
    const kept = await keptChatOnPool(live, live)
    expect(await endDuringDelete(kept, kept.remove)).toBe(false)
  }
)

it.skipIf(process.platform === 'win32')(
  'a daemon answer proves exit only if the recorded fence stayed the same during the ask',
  async () => {
    for (const nextFence of [4, 3]) {
      const kept = await keptChatOnPool()
      const { store } = kept
      const record = store.getRecord(SESSION)!
      const placement = (fence: number) => ({
        ...relayedPlacement(DAEMON.pid, process.pid),
        ...RUN,
        fence
      })
      let fence = 3
      installProviderRelayRecords({
        get: () => ({
          ...record,
          lease: { ...record.lease, ownerProcess: null },
          lastRunPlacement: placement(fence)
        }),
        list: () => []
      })
      const askedAtFence: (number | undefined)[] = []
      installProviderRelayRunGate(async (chatKey) => {
        askedAtFence.push(providerRelayPlacedRunOf(chatKey)?.placement.fence)
        fence = nextFence
        return 'gone'
      })
      expect(await endDuringDelete(kept, kept.remove)).toBe(nextFence === 3)
      expect(askedAtFence).toEqual([3])
      resetScriptedRelays()
    }
  }
)

const ENDED = { exit: { code: 0, signal: null }, ackedSeq: 19 }

function useListedDaemon(relays: Parameters<typeof scriptedDaemon>[1]) {
  const route = providerRelayRoute()!
  const requests: string[] = []
  const client = scriptedDaemon(DAEMON.instance, relays, requests)
  installProviderRelayRoute({ ...route, all: async () => [client] })
  return { client, requests }
}

it.skipIf(process.platform === 'win32')(
  'the host gate proves a listed exit with a settled tree without a close or a reattach',
  async () => {
    const kept = await keptChatOnPool()
    const { requests } = useListedDaemon(() => [
      { ...relayInfo(RUN.relayId), ...ENDED, agent: CODEX_SHARED_RELAY_AGENT }
    ])
    expect(await endDuringDelete(kept, kept.remove)).toBe(true)
    expect(requests).toEqual(['relayList'])
    expect(keptProviderRelay(SESSION)).toBeUndefined()
    expect(scriptedRelays()).toHaveLength(1)
  }
)

it.skipIf(process.platform === 'win32').each([
  ['the retry reaps the tree', true, false],
  ['the tree stays unproven', false, false],
  ['the daemon stops answering after an unproven close', false, true]
] as const)(
  'pooled deletion retries a listed exited relay’s close when %s',
  async (_case, reaped, daemonLost) => {
    const kept = await keptChatOnPool()
    const info = {
      ...relayInfo(RUN.relayId),
      ...ENDED,
      agent: CODEX_SHARED_RELAY_AGENT,
      treeCloseUnproven: true
    } satisfies ReturnType<typeof relayInfo>
    let listed: (typeof info)[] | 'busy' = [info]
    const { client, requests } = useListedDaemon(() => listed)
    const request = client.request.bind(client)
    let capturePreCloseList = false
    let preCloseListing: ReturnType<typeof listProviderRelayInstance> | undefined
    const answerPreCloseList = Promise.withResolvers<void>()
    vi.spyOn(client, 'request').mockImplementation(async (type, payload, timeout) => {
      if (type !== 'relayClose') {
        const response = request(type, payload, timeout)
        if (capturePreCloseList) {
          capturePreCloseList = false
          await answerPreCloseList.promise
        }
        return response
      }
      requests.push(type)
      expect(payload).toEqual({ relayId: RUN.relayId })
      expect(keptProviderRelay(SESSION)?.info).toEqual(info)
      if (reaped) {
        capturePreCloseList = true
        preCloseListing = listProviderRelayInstance(client, DAEMON.instance, true, true)
        listed = []
        // The pre-close snapshot stays in flight when the nested delete gate asks.
        setImmediate(answerPreCloseList.resolve)
      }
      if (daemonLost) {
        listed = 'busy'
        vi.spyOn(processIdentity, 'probeAgentSessionProcessIdentity').mockResolvedValue({
          outcome: 'pid-absent'
        })
      }
      return { closed: reaped }
    })

    const stopped = await endDuringDelete(kept, kept.remove)
    if (reaped) {
      expect((await preCloseListing)?.get(RUN.relayId)).toEqual(info)
    }
    expect(stopped).toBe(reaped)
    expect(requests).toEqual(
      reaped
        ? ['relayList', 'relayClose', 'relayList', 'relayList']
        : ['relayList', 'relayClose', 'relayList']
    )
    expect(keptProviderRelay(SESSION)?.info).toEqual(reaped ? undefined : info)
    expect(scriptedRelays()).toHaveLength(1)
  }
)

it.skipIf(process.platform === 'win32')(
  'the host gate reattaches and stops a kept run after the pool hands it back',
  async () => {
    const kept = await keptChatOnPool()
    const { requests } = useListedDaemon(() => [
      {
        ...relayInfo(RUN.relayId),
        chatKey: kept.server.relayed!.chatKey,
        agent: CODEX_SHARED_RELAY_AGENT
      }
    ])
    const detaching = Promise.withResolvers<void>()
    const detached = Promise.withResolvers<void>()
    vi.spyOn(kept.relay.channel.channel, 'detach').mockImplementation(async () => {
      detaching.resolve()
      await detached.promise
      return {}
    })

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    for (const lease of kept.server.leases) {
      await lease.close()
    }
    await vi.advanceTimersByTimeAsync(60_000)
    await detaching.promise
    const removing = kept.remove()
    await settleTurns()
    expect(requests).toEqual([])
    expect(kept.server.exited).toBe(false)
    detached.resolve()
    vi.useRealTimers()

    expect(await removing).toBe(true)
    expect(kept.server.keep.exitUnobserved).toBe(true)
    expect(requests).toEqual(['relayList'])
    expect(scriptedRelays()).toHaveLength(2)
    expect(scriptedRelays()[1]!.requests).toContain('thread/loaded/list')
  }
)

it.skipIf(process.platform === 'win32')(
  'a nested settlement ask that sees another run recorded proves nothing about this one',
  async () => {
    const kept = await keptChatOnPool()
    const record = kept.store.getRecord(SESSION)!
    const captured = providerRelayPlacedRunOf(SESSION)!.placement
    let placement = captured
    installProviderRelayRecords({
      get: () => ({ ...record, lastRunPlacement: placement }),
      list: () => []
    })
    const answers: ProviderRelayRunLiveness[] = ['kept', 'gone']
    installProviderRelayRunGate(async () => {
      const verdict = answers.shift()!
      if (verdict === 'gone') {
        placement = { ...captured, fence: captured.fence + 1, workload: 'replacement-workload' }
      }
      return verdict
    })
    const close = listKeptRelay(kept, RUN.relayId, DAEMON.instance, {
      ...ENDED,
      treeCloseUnproven: true
    })
    expect(await endDuringDelete(kept, kept.remove)).toBe(false)
    expect(close).toHaveBeenCalledExactlyOnceWith(RUN.relayId)
    expect(answers).toEqual([])
  }
)

it.skipIf(process.platform === 'win32').each(['record fence', 'daemon start'] as const)(
  'a close reply cannot advance deletion after the %s changes',
  async (changed) => {
    const kept = await keptChatOnPool()
    const record = kept.store.getRecord(SESSION)!
    let placement = providerRelayPlacedRunOf(SESSION)!.placement
    installProviderRelayRecords({
      get: () => ({ ...record, lastRunPlacement: placement }),
      list: () => []
    })
    kept.gate('kept', 'gone')
    const close = listKeptRelay(kept, RUN.relayId, DAEMON.instance, {
      ...ENDED,
      treeCloseUnproven: true
    })
    const { channel } = keptProviderRelay(SESSION)!
    close.mockImplementation(async () => {
      if (changed === 'record fence') {
        placement = { ...placement, fence: placement.fence + 1 }
      } else {
        vi.spyOn(channel, 'daemonInstance', 'get').mockReturnValue('another-start')
      }
      return { closed: true }
    })

    expect(await endDuringDelete(kept, kept.remove)).toBe(false)
    expect(close).toHaveBeenCalledExactlyOnceWith(RUN.relayId)
    expect(kept.asked).toEqual([SESSION])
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

it.skipIf(process.platform === 'win32')(
  'a shared relay keeps running while delete requires and cleans up proof for this chat’s own workload',
  async () => {
    const scan = vi.spyOn(leaseProcessScan, 'scanCodexLeaseProcesses').mockResolvedValue({
      bounded: true,
      unreadable: [],
      tagged: () => []
    })
    const kept = await keptChatOnPool(RUN, RUN, sharedCodexServerPool())
    const shared = { agent: CODEX_SHARED_RELAY_AGENT, attached: true }
    const close = listKeptRelay(kept, RUN.relayId, DAEMON.instance, shared)
    expect(await stopListedDedicatedProviderRelay(SESSION)).toBe(false)
    expect(keptProviderRelay(SESSION)).toBeDefined()
    expect(await kept.remove()).toBe(true)
    expect(scan).toHaveBeenCalledTimes(process.platform === 'linux' ? 1 : 0)

    const record = kept.store.getRecord(SESSION)!
    const recorded = providerRelayPlacedRunOf(SESSION)!.placement
    installProviderRelayRecords({
      get: () => ({ ...record, lastRunPlacement: { ...recorded, workload: 'another-workload' } }),
      list: () => []
    })
    expect(await stopListedDedicatedProviderRelay(SESSION)).toBe(false)
    installProviderRelayRecords({ get: () => kept.store.getRecord(SESSION), list: () => [] })

    const caller = { [BOT_TOOLS_TOKEN_ENV]: 'restricted-tool-grant' }
    const token = 'kept-chat-caller'
    restoreKeptSharedToolCaller(SESSION, { owner: 'owner', token, caller })
    noteProviderRelayRunVerdict(SESSION, beginProviderRelayRunAsk(SESSION), 'unknown')
    expect(providerRelayRunUnknown(SESSION)).toBe(true)
    expect(sharedToolProcessCaller(token)).toEqual(caller)
    expect(await stopListedDedicatedProviderRelay(SESSION)).toBe(true)
    expect(keptProviderRelay(SESSION)).toBeUndefined()
    expect(providerRelayRunUnknown(SESSION)).toBe(false)
    expect(sharedToolProcessCaller(token)).toBeNull()

    await kept.store.updateRecord(SESSION, {
      kind: 'pooled-run-part-ended',
      workload: RUN.workload
    })
    expect(codexPooledRunFromRecord(kept.store.getRecord(SESSION)!)).toBeNull()
    const restarted = listKeptRelay(kept, RUN.relayId, DAEMON.instance, shared, 'another-start')
    expect(await stopListedDedicatedProviderRelay(SESSION)).toBe(false)
    const attached = listKeptRelay(kept, RUN.relayId, DAEMON.instance, shared)
    expect(await stopListedDedicatedProviderRelay(SESSION)).toBe(true)
    expect([close, restarted, attached].flatMap((method) => method.mock.calls)).toEqual([])
    expect(kept.server.exited).toBe(false)
    await loseRelay(kept)
  }
)
