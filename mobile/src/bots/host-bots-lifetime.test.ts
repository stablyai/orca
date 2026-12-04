import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: {} }))

import { readHostBotsEntry } from './host-bot-store'
import {
  applyRelayInventory,
  mintRelayInventorySeq,
  registerHostBotsClient,
  removePairedHostBots,
  removeRelayedHostBots,
  resetHostBotsLifetimeForTest,
  takeRelayInventory
} from './host-bots-lifetime'
import { hostBotsKey, readHostBots } from './host-bots-read'
import { hostReadClient } from '../query/host-read-client'
import { scopeRpcClientToExecutionHost } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { flushed, listReply, statusReply, wire } from './test-support/host-bots-wire'

const KEY = hostBotsKey('mac-1')
const SERVER_KEY = hostBotsKey('mac-1', 'srv-1')

afterEach(() => {
  // Drops every published entry with its key, then forgets the fences.
  removePairedHostBots('mac-1')
  resetHostBotsLifetimeForTest()
})

describe('host bots read lifetime', () => {
  it('(g) a paired host removed while its status read is out sends no list and publishes nothing', async () => {
    const { client, sent, status } = wire()
    registerHostBotsClient('mac-1', client)
    const read = readHostBots(client, KEY)
    removePairedHostBots('mac-1')
    status[0]?.resolve(statusReply())

    expect(await read).toEqual({ kind: 'unreadable' })
    expect(sent).toHaveLength(0)
    expect(readHostBotsEntry(KEY)).toBeNull()
  })

  it('(h) a replaced client ends the joined flight of the old one: its answer publishes nothing', async () => {
    const old = wire()
    registerHostBotsClient('mac-1', old.client)
    const read = readHostBots(old.client, KEY)
    old.status[0]?.resolve(statusReply())
    await flushed()
    expect(old.sent.map((request) => request.method)).toEqual(['bots.list'])

    registerHostBotsClient('mac-1', wire().client)
    old.sent[0]?.resolve(listReply('Old'))

    expect(await read).toEqual({ kind: 'unreadable' })
    expect(readHostBotsEntry(KEY)).toBeNull()
  })

  it('(h) the same holds for a read sent with its own options', async () => {
    const old = wire()
    registerHostBotsClient('mac-1', old.client)
    const read = readHostBots(old.client, KEY, {})
    old.status[0]?.resolve(statusReply())
    await flushed()
    registerHostBotsClient('mac-1', wire().client)
    old.sent[0]?.resolve(listReply('Old'))

    expect(await read).toEqual({ kind: 'unreadable' })
    expect(readHostBotsEntry(KEY)).toBeNull()
  })

  it('(k) a reconnect sends its own list, and the read from before it cannot publish over it', async () => {
    const { client, sent, status, reconnect } = wire()
    registerHostBotsClient('mac-1', client)
    const before = readHostBots(client, KEY)
    status[0]?.resolve(statusReply())
    await flushed()

    reconnect()
    const after = readHostBots(client, KEY)
    await flushed()
    status[1]?.resolve(statusReply())
    await flushed()
    // Not joined: the reader after the reconnect has its own list on the wire.
    expect(sent).toHaveLength(2)

    // The older answer lands first, and still publishes nothing: its connection is gone.
    sent[0]?.resolve(listReply('Stale'))
    expect(await before).toEqual({ kind: 'unreadable' })
    expect(readHostBotsEntry(KEY)).toBeNull()
    sent[1]?.resolve(listReply('Fresh'))
    expect((await after).kind).toBe('bots')
    expect(readHostBotsEntry(KEY)?.bots.map((bot) => bot.name)).toEqual(['Fresh'])
  })

  it('reads through a read view, routed either way round, belong to the registered connection', async () => {
    const { client, sent, status } = wire()
    registerHostBotsClient('mac-1', client)
    const reads = [
      readHostBots(hostReadClient(client), KEY),
      readHostBots(
        scopeRpcClientToExecutionHost(hostReadClient(client), 'runtime:srv-1'),
        SERVER_KEY
      ),
      readHostBots(
        hostReadClient(scopeRpcClientToExecutionHost(client, 'runtime:srv-2')),
        hostBotsKey('mac-1', 'srv-2')
      )
    ]
    for (let round = 0; round < 3; round += 1) {
      status.forEach((request) => request.resolve(statusReply()))
      await flushed()
    }
    expect(sent).toHaveLength(3)
    sent.forEach((request) => request.resolve(listReply('Own')))

    expect((await Promise.all(reads)).map((read) => read.kind)).toEqual(['bots', 'bots', 'bots'])
    expect(readHostBotsEntry(KEY)?.bots.map((bot) => bot.name)).toEqual(['Own'])
  })

  it("a host's first client registered while its read is out keeps the read; a second one ends it", async () => {
    const first = wire()
    // Read before the connection owner registered anything: the read's own connection owns it.
    const read = readHostBots(first.client, KEY)
    registerHostBotsClient('mac-1', first.client)
    first.status[0]?.resolve(statusReply())
    await flushed()
    first.sent[0]?.resolve(listReply('First'))
    expect((await read).kind).toBe('bots')

    const again = readHostBots(first.client, KEY)
    first.status.at(-1)?.resolve(statusReply())
    await flushed()
    registerHostBotsClient('mac-1', wire().client)
    first.sent.at(-1)?.resolve(listReply('Stale'))
    expect(await again).toEqual({ kind: 'unreadable' })
  })

  it('(j) an inventory read older than one already applied changes nothing', () => {
    const older = mintRelayInventorySeq('mac-1')
    const newer = mintRelayInventorySeq('mac-1')

    expect(applyRelayInventory('mac-1', newer)).toBe(true)
    expect(applyRelayInventory('mac-1', older)).toBe(false)
    expect(applyRelayInventory('mac-1', newer)).toBe(false)
  })

  it('(i) losing the relay ends a server read but keeps the paired host own one; an inventory revives it', async () => {
    const { client, sent, status } = wire()
    registerHostBotsClient('mac-1', client)
    const server = readHostBots(client, SERVER_KEY)
    const own = readHostBots(client, KEY)
    status[0]?.resolve(statusReply())
    await flushed()
    expect(sent).toHaveLength(2)

    removeRelayedHostBots('mac-1')
    sent[0]?.resolve(listReply('Server'))
    sent[1]?.resolve(listReply('Own'))

    expect(await server).toEqual({ kind: 'unreadable' })
    expect((await own).kind).toBe('bots')
    expect(readHostBotsEntry(SERVER_KEY)).toBeNull()
    // The server stays tombstoned until an inventory lists it ready again.
    expect(await readHostBots(client, SERVER_KEY)).toEqual({ kind: 'unreadable' })
    takeRelayInventory('mac-1', [{ hostId: 'srv-1', ready: true }])
    const again = readHostBots(client, SERVER_KEY)
    await flushed()
    sent.at(-1)?.resolve(listReply('Server'))
    expect((await again).kind).toBe('bots')
  })
})
