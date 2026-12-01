import { afterEach, expect, it, vi } from 'vitest'
import {
  installProviderRelayRoute,
  setProviderRelayRunPlacement
} from '../../../provider-relay/app-provider-relays'
import { installProviderRelayRecords } from '../../../provider-relay/provider-relay-placed-records'
import { providerRelayRoute } from '../../../provider-relay/provider-relay-route'
import { providerOutcomeLost } from '../../../provider-process/provider-process-exit-status'
import { agentSessionRunPlacement } from '../../../../shared/agent-session/lifecycle/agent-session-run-placement'
import { createQueuedMessageTestRig } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION as SESSION } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { INSTANCE } from '../../../native-chat/agent-session-wire/host/testing/provider-relay-kept-run.test-fixture'
import { CodexSharedServer } from './codex-shared-server'
import { chat, launch, startThread } from './codex-shared-server-pool-fixture'
import {
  failNextScriptedOpen,
  relayedPool,
  resetScriptedRelays,
  scriptedRelays,
  settleTurns
} from './codex-shared-server-relayed.test-fixture'

vi.mock('../codex-app-server-relay', async (original) =>
  (await import('./codex-shared-server-relayed.test-fixture')).withScriptedRelay(await original())
)

// A shared server handed back to its daemon, or lost with its relay, proves nothing about the
// work of a chat still leaving it: that chat's run stays where its daemon start can answer for it.

const HANDED_BACK = 'codex app-server handed back to its daemon'
const rigs: { dispose: () => Promise<void> }[] = []

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  installProviderRelayRoute(null)
  installProviderRelayRecords(null)
  resetScriptedRelays()
  await Promise.all(rigs.splice(0).map((rig) => rig.dispose()))
})

/**
 * Chats A and B on one relayed server. A has a thread and is leaving: its release is past the
 * point where it left the server's leases, held in the process sweep. B has left.
 */
async function leavingChat(beforeBLeaves?: () => void) {
  const sweepA = Promise.withResolvers<boolean>()
  let leaseA = ''
  const swept = vi.fn(async (leaseId: string) => (leaseId === leaseA ? sweepA.promise : true))
  const pool = relayedPool(swept)
  const exits = vi.spyOn(CodexSharedServer.prototype, 'exitedWith')
  const connA = await pool.open(launch(), chat().handlers, { sessionId: SESSION, skillRoots: [] })
  const connB = await pool.open(launch(), chat().handlers, { sessionId: 'chat-b', skillRoots: [] })
  await startThread(connA)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a pool's connection is its lease
  leaseA = (connA as unknown as { id: string }).id
  setProviderRelayRunPlacement(SESSION, {
    kind: 'relayed',
    relayId: 'pool-relay',
    daemon: { instance: INSTANCE, pid: 7, startedAtMs: 1 },
    workload: leaseA
  })
  // The record is the host's, made outside the route: its attach must not look for kept agents.
  const route = providerRelayRoute()
  installProviderRelayRoute(null)
  const rig = await createQueuedMessageTestRig()
  rigs.push(rig)
  installProviderRelayRoute(route)
  // Chat B has no record here; its own part's end is proven and none of this test's business.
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
  beforeBLeaves?.()
  // The last chat here leaving starts the server's idle wait before it goes back to its daemon.
  await connB.close()
  return {
    relay: scriptedRelays()[0]!,
    exits,
    partEnded,
    closedA,
    sweepA,
    leaseA,
    placement: () => agentSessionRunPlacement(rig.store.getRecord(SESSION)!),
    pool
  }
}

type Leaving = Awaited<ReturnType<typeof leavingChat>>

/** The relay drops; its reattach waits on the daemon until the test fails it. */
function dropRelay(chat: Leaving) {
  chat.relay.channel.sink().disconnected()
}

/** What the pool's hand-back does once its idle wait and open-work read are done. */
async function handBack(server: CodexSharedServer) {
  const handed = await server.keep.handToDaemon(null)
  if (handed) {
    server.exitedWith(new Error(HANDED_BACK))
  }
  return handed
}

async function finishRelease(chat: Leaving) {
  chat.sweepA.resolve(true)
  await chat.closedA
  await Promise.all(chat.partEnded.mock.results.map((result) => result.value))
}

function serverOf(chat: Leaving): CodexSharedServer {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pool's one server
  return (chat.pool as unknown as { servers: Map<string, CodexSharedServer[]> }).servers
    .values()
    .next().value?.[0] as CodexSharedServer
}

it.skipIf(process.platform === 'win32')(
  "a relay lost with its daemon reaches the server's exit marked as lost",
  async () => {
    const chat = await leavingChat()
    dropRelay(chat)
    chat.relay.connect.reject(new Error('the daemon is gone'))
    await vi.waitFor(() => expect(chat.exits).toHaveBeenCalled())
    expect(providerOutcomeLost(chat.exits.mock.calls[0]![0])).toBe(true)
    await finishRelease(chat)
  }
)

it.skipIf(process.platform === 'win32')(
  "a server that never connected reports an ordinary exit and ends no chat's part",
  async () => {
    const pool = relayedPool(async () => true)
    const exits = vi.spyOn(CodexSharedServer.prototype, 'exitedWith')
    failNextScriptedOpen(new Error('the daemon refused the spawn'))
    await expect(
      pool.open(launch(), chat().handlers, { sessionId: SESSION, skillRoots: [] })
    ).rejects.toThrow()
    expect(exits).toHaveBeenCalledTimes(1)
    expect(providerOutcomeLost(exits.mock.calls[0]![0])).toBe(false)
  }
)

it.skipIf(process.platform === 'win32')(
  'a hand-back while the relay reconnects keeps the leaving chat run, whichever exit lands first',
  async () => {
    for (const failsBeforeDetachSettles of [true, false]) {
      const chat = await leavingChat()
      const server = serverOf(chat)
      dropRelay(chat)
      let handing: Promise<boolean>
      if (failsBeforeDetachSettles) {
        // The detach's flush waits on a line the reader took but no ack covered yet.
        chat.relay.durable.hold = Promise.withResolvers<void>()
        const calls = chat.relay.durable.calls
        chat.relay.channel.emit(JSON.stringify({ method: 'account/updated', params: {} }))
        await settleTurns()
        handing = handBack(server)
        await vi.waitFor(() => expect(chat.relay.durable.calls).toBeGreaterThan(calls))
        chat.relay.connect.reject(new Error('another daemon start answered'))
        await settleTurns()
        chat.relay.durable.hold.resolve()
      } else {
        handing = handBack(server)
        await handing
        chat.relay.connect.reject(new Error('another daemon start answered'))
      }
      expect(await handing).toBe(true)
      await settleTurns()
      await finishRelease(chat)
      expect(chat.partEnded).not.toHaveBeenCalledWith(SESSION, expect.anything())
      expect(chat.placement()).toMatchObject({ kind: 'relayed', workload: chat.leaseA })
      expect(server.keep.endedChats.has(SESSION)).toBe(false)
      // Failing before the detach settled, the reattach still ended the child as lost.
      expect(chat.relay.child.outcomeLost === true).toBe(failsBeforeDetachSettles)
      await Promise.all(rigs.splice(0).map((rig) => rig.dispose()))
      resetScriptedRelays()
      chat.exits.mockRestore()
    }
  }
)

it.skipIf(process.platform === 'win32')(
  "an observed exit, with or without a hand-back after it, ends the leaving chat's part",
  async () => {
    for (const handBackAfter of [false, true]) {
      const chat = await leavingChat()
      const server = serverOf(chat)
      chat.relay.channel.sink().exit({ code: 0, signal: null })
      if (handBackAfter) {
        // The child already ended: nothing is handed back, and the flags are clear by its exit.
        expect(await handBack(server)).toBe(false)
      }
      await vi.waitFor(() => expect(chat.exits).toHaveBeenCalled())
      expect(providerOutcomeLost(chat.exits.mock.calls[0]![0])).toBe(false)
      await finishRelease(chat)
      expect(chat.partEnded).toHaveBeenCalledWith(SESSION, chat.leaseA)
      expect(chat.placement()?.kind).toBe('direct')
      await Promise.all(rigs.splice(0).map((rig) => rig.dispose()))
      resetScriptedRelays()
      chat.exits.mockRestore()
    }
  }
)

it.skipIf(process.platform === 'win32')(
  "the pool's own idle hand-back keeps the leaving chat's run, whichever exit lands first",
  async () => {
    for (const failsBeforeDetachSettles of [true, false]) {
      const chat = await leavingChat(() =>
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      )
      const server = serverOf(chat)
      const handTo = vi.spyOn(server.keep, 'handToDaemon')
      dropRelay(chat)
      if (failsBeforeDetachSettles) {
        chat.relay.durable.hold = Promise.withResolvers<void>()
      }
      // Its idle wait ends: the open work is read (its replies are lines no ack covers yet), then
      // the server goes back to its daemon.
      await vi.advanceTimersByTimeAsync(60_000)
      await vi.waitFor(() => expect(handTo).toHaveBeenCalledTimes(1))
      if (failsBeforeDetachSettles) {
        await settleTurns()
        chat.relay.connect.reject(new Error('another daemon start answered'))
        await settleTurns()
        chat.relay.durable.hold!.resolve()
        expect(await handTo.mock.results[0]!.value).toBe(true)
      } else {
        expect(await handTo.mock.results[0]!.value).toBe(true)
        chat.relay.connect.reject(new Error('another daemon start answered'))
      }
      await settleTurns()
      vi.useRealTimers()
      await finishRelease(chat)
      expect(
        chat.exits.mock.calls.some(([error]) => error.message === HANDED_BACK) ||
          chat.relay.child.outcomeLost === true
      ).toBe(true)
      expect(chat.partEnded).not.toHaveBeenCalledWith(SESSION, expect.anything())
      expect(chat.placement()).toMatchObject({ kind: 'relayed', workload: chat.leaseA })
      expect(chat.relay.child.outcomeLost === true).toBe(failsBeforeDetachSettles)
      await Promise.all(rigs.splice(0).map((rig) => rig.dispose()))
      resetScriptedRelays()
      chat.exits.mockRestore()
    }
  }
)
