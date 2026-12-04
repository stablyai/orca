import { expect, it } from 'vitest'
import { MAX_LISTED_CHAT_KEYS, ProviderRelayChatIndex } from './provider-relay-chat-index'

type Relay = { relayId: string; chatKey: string }

it("lists only the named chats' live relays, and asks for every relay past the key limit", () => {
  const index = new ProviderRelayChatIndex<Relay>()
  const all = new Map<string, Relay>()
  const first = { relayId: 'r1', chatKey: 'a' }
  for (const relay of [first, { relayId: 'r2', chatKey: 'a' }, { relayId: 'r3', chatKey: 'b' }]) {
    all.set(relay.relayId, index.add(relay))
  }
  expect(index.pick(['a', 'missing', 7])?.map((relay) => relay.relayId)).toEqual(['r1', 'r2'])
  // An ended relay leaves the index with the daemon's own map, so it is never listed as running.
  index.removeFrom(all, first)
  expect(all.has('r1')).toBe(false)
  expect(index.pick(['a'])?.map((relay) => relay.relayId)).toEqual(['r2'])
  expect(index.pick([])).toEqual([])
  // An app from before the filter sends none; an oversized ask can't be answered from the index.
  expect(index.pick(undefined)).toBeNull()
  expect(index.pick(Array.from({ length: MAX_LISTED_CHAT_KEYS + 1 }, () => 'a'))).toBeNull()
  index.clear()
  expect(index.pick(['b'])).toEqual([])
})
