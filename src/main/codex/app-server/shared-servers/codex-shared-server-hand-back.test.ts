import { afterEach, expect, it, vi } from 'vitest'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import {
  installProviderRelayRoute,
  installProviderRelayRunGate,
  setProviderRelayRunPlacement
} from '../../../provider-relay/app-provider-relays'
import {
  forgetListedProviderRelayChat,
  rememberKeptProviderRelay
} from '../../../provider-relay/provider-relay-launch-inventory'
import { relay as relayInfo } from '../../../native-chat/agent-session-wire/host/testing/provider-relay-kept-run.test-fixture'
import { installProviderRelayRecords } from '../../../provider-relay/provider-relay-placed-records'
import { providerOutcomeLost } from '../../../provider-process/provider-process-exit-status'
import { HOST_TEST_SESSION as SESSION } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { CodexSharedServer } from './codex-shared-server'
import { chat as chatHandlers, launch } from './codex-shared-server-pool-fixture'
import {
  failNextScriptedOpen,
  leavingChat,
  leaseOf,
  relayedPool,
  resetScriptedRelays,
  scriptedRelays,
  settleTurns,
  type LeavingChat
} from './codex-shared-server-relayed.test-fixture'

vi.mock('../codex-app-server-relay', async (original) =>
  (await import('./codex-shared-server-relayed.test-fixture')).withScriptedRelay(await original())
)

// A shared server handed back to its daemon, or lost with its relay, proves nothing about the
// work of a chat still leaving it: that chat's run stays where its daemon start can answer for it.

const HANDED_BACK = 'codex app-server handed back to its daemon'
const chats: LeavingChat[] = []

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  installProviderRelayRoute(null)
  installProviderRelayRunGate(null)
  installProviderRelayRecords(null)
  forgetListedProviderRelayChat(SESSION)
  resetScriptedRelays()
  await Promise.all(chats.splice(0).map((leaving) => leaving.dispose()))
})

async function leaving(beforeBLeaves?: () => void): Promise<LeavingChat> {
  const chat = await leavingChat(beforeBLeaves ? { beforeBLeaves } : {})
  chats.push(chat)
  return chat
}

/** What the pool's hand-back does once its idle wait and open-work read are done. */
async function handBack(server: CodexSharedServer): Promise<boolean> {
  const handed = await server.keep.handToDaemon(null)
  if (handed) {
    server.exitedWith(new Error(HANDED_BACK))
  }
  return handed
}

/** The relay drops, and a held line waits for its ack, so a detach's flush can't finish yet. */
async function dropRelayWithFlushHeld(chat: LeavingChat) {
  chat.relay.channel.sink().disconnected(false)
  chat.relay.durable.hold = Promise.withResolvers<void>()
  chat.relay.channel.emit(JSON.stringify({ method: 'account/updated', params: {} }))
  await settleTurns()
}

function expectExits(chat: LeavingChat, lost: boolean[]) {
  expect(chat.exits.mock.calls.map(([error]) => providerOutcomeLost(error))).toEqual(lost)
}

it.skipIf(process.platform === 'win32')(
  "a relay lost with its daemon reaches the server's exit marked as lost",
  async () => {
    const chat = await leaving()
    chat.relay.channel.sink().disconnected(false)
    chat.relay.connect.reject(new Error('the daemon is gone'))
    await vi.waitFor(() => expect(chat.exits).toHaveBeenCalled())
    expectExits(chat, [true])
    await chat.finishRelease()
  }
)

it.skipIf(process.platform === 'win32')(
  "a server that never connected reports an ordinary exit and ends no chat's part",
  async () => {
    const pool = relayedPool(async () => true)
    const exits = vi.spyOn(CodexSharedServer.prototype, 'exitedWith')
    failNextScriptedOpen(new Error('the daemon refused the spawn'))
    await expect(
      pool.open(launch(), chatHandlers().handlers, { sessionId: SESSION, skillRoots: [] })
    ).rejects.toThrow('the daemon refused the spawn')
    expect(exits.mock.calls.map(([error]) => providerOutcomeLost(error))).toEqual([false])
  }
)

it.skipIf(process.platform === 'win32')(
  'a reconnect failing while a refused hand-off flushes ends nothing as lost, and the run is kept',
  async () => {
    const chat = await leaving()
    await dropRelayWithFlushHeld(chat)
    chat.relay.detachFails = new Error('the daemon no longer knows this relay')
    // The hand-off's flush waits on the held ack.
    const handing = handBack(chat.server)
    await settleTurns()
    chat.relay.connect.reject(new Error('another daemon start answered'))
    await settleTurns()
    chat.relay.durable.hold!.resolve()
    // The refused detach request is swallowed: the stream drop already detached it daemon-side.
    expect(await handing).toBe(true)
    await chat.finishRelease()
    expect(chat.relay.child.outcomeLost).toBeUndefined()
    expectExits(chat, [false, false])
    expect(chat.exits.mock.calls[0]![0].message).toBe(HANDED_BACK)
    chat.expectRunKept()
  }
)

it.skipIf(process.platform === 'win32')(
  'a reconnect failing after the hand-off settled: only the hand-back exits, and the run is kept',
  async () => {
    const chat = await leaving()
    chat.relay.channel.sink().disconnected(false)
    expect(await handBack(chat.server)).toBe(true)
    chat.relay.connect.reject(new Error('another daemon start answered'))
    await settleTurns()
    await chat.finishRelease()
    expect(chat.relay.child.outcomeLost).toBeUndefined()
    // The hand-back's exit, then its reap's close reporting that same exit (dropped): none is lost.
    expectExits(chat, [false, false])
    expect(chat.exits.mock.calls[0]![0].message).toBe(HANDED_BACK)
    chat.expectRunKept()
  }
)

it.skipIf(process.platform === 'win32')(
  "the pool's idle hand-back, with a reconnect failing before it settles, keeps the run",
  async () => {
    const chat = await leaving(() =>
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    )
    const handing = vi.spyOn(chat.server.keep, 'handToDaemon')
    chat.relay.channel.sink().disconnected(false)
    // Its open-work replies are lines no ack covers yet: the hand-off's flush waits on them.
    chat.relay.durable.hold = Promise.withResolvers<void>()
    await vi.advanceTimersByTimeAsync(60_000)
    await vi.waitFor(() => expect(handing).toHaveBeenCalledTimes(1))
    await settleTurns()
    chat.relay.connect.reject(new Error('another daemon start answered'))
    await settleTurns()
    chat.relay.durable.hold.resolve()
    expect(await handing.mock.results[0]!.value).toBe(true)
    await settleTurns()
    vi.useRealTimers()
    await chat.finishRelease()
    expectExits(chat, [false, false])
    expect(chat.exits.mock.calls[0]![0].message).toBe(HANDED_BACK)
    chat.expectRunKept()
  }
)

it.skipIf(process.platform === 'win32')(
  "the pool's idle hand-back, refused by the daemon and then losing its relay, keeps the run",
  async () => {
    const chat = await leaving(() =>
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    )
    const handing = vi.spyOn(chat.server.keep, 'handToDaemon')
    chat.relay.channel.sink().disconnected(false)
    chat.relay.detachFails = new Error('the daemon no longer knows this relay')
    await vi.advanceTimersByTimeAsync(60_000)
    await vi.waitFor(() => expect(handing).toHaveBeenCalledTimes(1))
    expect(await handing.mock.results[0]!.value).toBe(true)
    chat.relay.connect.reject(new Error('another daemon start answered'))
    await settleTurns()
    vi.useRealTimers()
    await chat.finishRelease()
    // The hand-back's exit, then its reap's close reporting that same exit (dropped): none is lost.
    expectExits(chat, [false, false])
    expect(chat.exits.mock.calls[0]![0].message).toBe(HANDED_BACK)
    chat.expectRunKept()
  }
)

it.skipIf(process.platform === 'win32')(
  "an observed exit ends the leaving chat's part",
  async () => {
    const chat = await leaving()
    chat.relay.channel.sink().exit({ code: 0, signal: null })
    await vi.waitFor(() => expect(chat.exits).toHaveBeenCalled())
    await chat.finishRelease()
    expectExits(chat, [false])
    expect(chat.placement()?.kind).toBe('direct')
  }
)

it.skipIf(process.platform === 'win32')(
  "an observed exit just before a hand-back still ends the leaving chat's part",
  async () => {
    const chat = await leaving()
    chat.relay.channel.sink().exit({ code: 0, signal: null })
    // The child already ended: nothing is handed back, and no hand-off flag is up at its exit.
    expect(await handBack(chat.server)).toBe(false)
    await vi.waitFor(() => expect(chat.exits).toHaveBeenCalled())
    await chat.finishRelease()
    expectExits(chat, [false])
    expect(chat.placement()?.kind).toBe('direct')
  }
)

async function pooledProofFixture() {
  const pool = relayedPool(async () => true)
  const lease = leaseOf(
    await pool.open(launch(), chatHandlers().handlers, { sessionId: SESSION, skillRoots: [] })
  )
  const server = lease.host
  if (!(server instanceof CodexSharedServer) || !server.relayed) {
    throw new Error('expected a relayed shared server')
  }
  const run = {
    relayId: 'pool-relay',
    daemon: { instance: 'daemon-start', pid: 7, startedAtMs: 1 },
    workload: lease.id
  }
  setProviderRelayRunPlacement(server.relayed.chatKey, { ...run, kind: 'relayed' })
  pool.kept.placeRun(SESSION, server, lease)
  const records = new Map<string, ReturnType<typeof agentSessionRecordFixture>>()
  const endPooledRunPart = vi.fn(async () => {
    throw new Error('failed retirement write')
  })
  installProviderRelayRecords({
    get: (id) => records.get(id) ?? null,
    list: () => [...records.values()],
    endPooledRunPart
  })
  return { pool, server, run, lease, records, endPooledRunPart }
}

it.skipIf(process.platform === 'win32')(
  'evicts partial and failed retirement evidence when pooled placements change',
  async () => {
    const { pool, server, run, lease, records } = await pooledProofFixture()
    for (let i = 0; i < 10; i++) {
      const sessionId = `abandoned-${i}`
      const workload = `workload-${i}`
      const record = agentSessionRecordFixture({
        sessionId,
        lastRunPlacement: {
          ...run,
          workload,
          kind: 'relayed',
          fence: 1,
          agent: {
            hostId: 'local',
            pid: process.pid,
            spawnToken: 'spawn-token',
            processStartTimeMs: 1
          }
        }
      })
      records.set(sessionId, record)
      server.keep.recordPartial?.(sessionId, workload, ['old-thread'], true)
      expect(pool.kept['partials'].size).toBe(1)
      const replaced = { ...record, lastRunPlacement: { kind: 'direct' as const, fence: 2 } }
      records.set(sessionId, replaced)
      await pool.kept.barrier(sessionId, false)
      expect(pool.kept['partials'].size).toBe(0)
      records.set(sessionId, record)
      expect(server.keep.recordEnd?.(sessionId, workload)).toBe(true)
      await expect(pool.kept.barrier(sessionId, false)).rejects.toThrow()
      expect(pool.kept['ends'].size).toBe(1)
      if (i % 2) {
        records.set(sessionId, { ...record, lastRunPlacement: { kind: 'direct', fence: 2 } })
      } else {
        records.delete(sessionId)
      }
      pool.kept.prune(sessionId)
      expect(pool.kept['partials'].size + pool.kept['ends'].size).toBe(0)
    }
    await lease.close()
  }
)

it.skipIf(process.platform === 'win32')(
  'retries a failed retirement across an aborted delete and hand-back until the relay is gone',
  async () => {
    const { pool, server, run, lease, records, endPooledRunPart } = await pooledProofFixture()
    records.set(SESSION, pooledRecord(run))
    expect(await lease.close()).toBe(true)
    await vi.waitFor(() => expect(endPooledRunPart).toHaveBeenCalledTimes(1))
    expect(server.keep.endedChats.has(SESSION)).toBe(true)
    const deletion = { sessionId: SESSION, run, rootThreadIds: [] }
    expect(await pool.stopKeptChat(deletion)).toBe(true)
    // The delete aborts before removing the record.
    expect(await handBack(server)).toBe(true)
    await expect(pool.kept.barrier(SESSION, false)).rejects.toThrow(
      'agent_kept_running_unreachable'
    )
    expect(endPooledRunPart).toHaveBeenCalledTimes(2)
    installProviderRelayRunGate(async () => 'gone')
    expect(await pool.stopKeptChat(deletion)).toBe(true)
    expect(await pool.kept.barrier(SESSION, false)).toEqual(run)
    expect(endPooledRunPart).toHaveBeenCalledTimes(2)
  }
)

function pooledRecord(run: Awaited<ReturnType<typeof pooledProofFixture>>['run']) {
  return agentSessionRecordFixture({
    sessionId: SESSION,
    lastRunPlacement: {
      ...run,
      kind: 'relayed',
      fence: 1,
      agent: {
        hostId: 'local',
        pid: process.pid,
        spawnToken: 'spawn-token',
        processStartTimeMs: 1
      }
    }
  })
}

it.skipIf(process.platform === 'win32')(
  'refuses delete when the pending relay query finds a replacement placement',
  async () => {
    const { pool, server, run, lease, records } = await pooledProofFixture()
    records.set(SESSION, pooledRecord(run))
    expect(await lease.close()).toBe(true)
    expect(await handBack(server)).toBe(true)
    installProviderRelayRunGate(async () => {
      records.set(SESSION, pooledRecord({ ...run, relayId: 'replacement-relay' }))
      rememberKeptProviderRelay(SESSION, {
        channel: scriptedRelays()[0].channel.channel,
        info: relayInfo('replacement-relay'),
        daemonInstance: run.daemon.instance
      })
      return 'kept'
    })
    await expect(pool.kept.serverForDelete(SESSION, run)).resolves.toEqual({ kind: 'unreachable' })
  }
)

it.skipIf(process.platform === 'win32')(
  'reopens after hand-back and failed retirement only when the relay is proven gone',
  async () => {
    const { pool, server, run, lease, records, endPooledRunPart } = await pooledProofFixture()
    records.set(SESSION, pooledRecord(run))
    const open = () =>
      pool.open(launch(), chatHandlers().handlers, {
        sessionId: SESSION,
        skillRoots: [],
        start: { startedFor: undefined, passive: false, current: () => true }
      })
    expect(await lease.close()).toBe(true)
    await vi.waitFor(() => expect(endPooledRunPart).toHaveBeenCalledTimes(1))
    await expect(open()).rejects.toMatchObject({ code: 'held-by-other' })
    expect(await handBack(server)).toBe(true)
    for (const verdict of ['kept', 'unknown'] as const) {
      installProviderRelayRunGate(async () => verdict)
      await expect(open()).rejects.toMatchObject({ code: 'held-by-other' })
    }
    installProviderRelayRunGate(async () => 'gone')
    const fresh = leaseOf(await open())
    expect(fresh.host).not.toBe(server)
    expect(pool.kept['ends'].size).toBe(0)
    await fresh.close()
  }
)
