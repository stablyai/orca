import { afterEach, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: {} }))

import { readBotComputerAnswers } from './bot-link-host-reads'
import { readHostBotsEntry } from './host-bot-store'
import {
  applyRelayInventory,
  mintRelayInventorySeq,
  registerHostBotsClient,
  removePairedHostBots,
  resetHostBotsLifetimeForTest
} from './host-bots-lifetime'
import { hostBotsKey, readHostBots } from './host-bots-read'
import { flushed, listReply, statusReply, wire } from './test-support/host-bots-wire'

const SERVER_KEY = hostBotsKey('mac-1', 'srv-1')

afterEach(() => {
  removePairedHostBots('mac-1')
  resetHostBotsLifetimeForTest()
})

/** Publishes the relayed server's bots through `link`, as a read of the current connection does. */
async function serverListed(link: ReturnType<typeof wire>): Promise<void> {
  const read = readHostBots(link.client, SERVER_KEY)
  link.status.at(-1)?.resolve(statusReply())
  await flushed()
  link.sent.at(-1)?.resolve(listReply('Server'))
  expect((await read).kind).toBe('bots')
}

it("an inventory read through a replaced connection leaves the new connection's servers alone", async () => {
  const old = wire()
  registerHostBotsClient('mac-1', old.client)
  // Out before the replacement; the computer it reaches says it relays to no server.
  const answers = readBotComputerAnswers(old.client, 'mac-1')
  const fresh = wire()
  registerHostBotsClient('mac-1', fresh.client)
  await serverListed(fresh)

  old.status[0]?.resolve(statusReply())
  await answers
  expect(readHostBotsEntry(SERVER_KEY)?.bots.map((bot) => bot.name)).toEqual(['Server'])
})

it('an inventory read from before a reconnect changes nothing after it', async () => {
  const link = wire()
  registerHostBotsClient('mac-1', link.client)
  const answers = readBotComputerAnswers(link.client, 'mac-1')
  link.reconnect()
  await serverListed(link)

  link.status[0]?.resolve(statusReply())
  await flushed()
  // The computer's own list, read now through the current connection, lands as usual.
  link.sent.at(-1)?.resolve(listReply('Own'))
  await answers
  expect(readHostBotsEntry(SERVER_KEY)?.bots.map((bot) => bot.name)).toEqual(['Server'])
})

it('removing or replacing a computer spends every inventory read started before; numbers never come round again', () => {
  const before = mintRelayInventorySeq('mac-1')
  removePairedHostBots('mac-1')
  expect(applyRelayInventory('mac-1', before)).toBe(false)

  registerHostBotsClient('mac-1', wire().client)
  const beforeReplace = mintRelayInventorySeq('mac-1')
  expect(beforeReplace).toBeGreaterThan(before)
  registerHostBotsClient('mac-1', wire().client)
  expect(applyRelayInventory('mac-1', beforeReplace)).toBe(false)
  expect(applyRelayInventory('mac-1', mintRelayInventorySeq('mac-1'))).toBe(true)
})
