import { afterEach, expect, it, vi } from 'vitest'
import { installProviderRelayRoute } from '../../../provider-relay/app-provider-relays'
import { installProviderRelayRecords } from '../../../provider-relay/provider-relay-placed-records'
import { providerOutcomeLost } from '../../../provider-process/provider-process-exit-status'
import { HOST_TEST_SESSION as SESSION } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { CodexSharedServer } from './codex-shared-server'
import { chat as chatHandlers, launch } from './codex-shared-server-pool-fixture'
import {
  failNextScriptedOpen,
  leavingChat,
  relayedPool,
  resetScriptedRelays,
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
  installProviderRelayRecords(null)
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
