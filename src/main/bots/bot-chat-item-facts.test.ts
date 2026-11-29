import { afterEach, describe, expect, it } from 'vitest'
import type { BotItemAddInput, BotItemBotActor } from './bot-items-input'
import { BotItemsStore } from './bot-items-store'

const home: BotItemBotActor = { kind: 'bot', botId: 'bot-a', chatId: 'chat-home' }
const side: BotItemBotActor = { kind: 'bot', botId: 'bot-a', chatId: 'chat-side' }
const otherBot: BotItemBotActor = { kind: 'bot', botId: 'bot-b', chatId: 'chat-b' }
const owner = { kind: 'owner' } as const

const stores: BotItemsStore[] = []

afterEach(() => {
  stores.splice(0).forEach((store) => store.dispose())
})

function input(overrides: Partial<BotItemAddInput> = {}): BotItemAddInput {
  return {
    ownerBotId: 'bot-a',
    chatId: 'chat-home',
    source: { kind: 'home', title: 'Home Chat' },
    title: 'Share dialog',
    status: 'planned',
    links: [],
    ...overrides
  }
}

describe('chatItemFacts', () => {
  it('counts each chat’s items and its open ones, for one bot only', () => {
    const store = BotItemsStore.open(':memory:')
    stores.push(store)
    const a = store.add(input({ title: 'A' }), home).uid
    const b = store.add(input({ title: 'B' }), home).uid
    store.add(input({ title: 'C', chatId: 'chat-side' }), side)
    store.add(input({ title: 'Theirs', ownerBotId: 'bot-b', chatId: 'chat-b' }), otherBot)

    store.ownerStatus({ uids: [a], to: 'canceled', reason: 'Handed to someone else' }, owner)
    store.ownerStatus({ uids: [b], to: 'done' }, owner)

    const facts = store.chatItemFacts('bot-a')
    expect(Object.keys(facts).toSorted()).toEqual(['chat-home', 'chat-side'])
    expect(facts['chat-home']).toMatchObject({ total: 2, open: 0 })
    expect(facts['chat-home']?.lastClosedAt).toEqual(expect.any(Number))
    expect(facts['chat-side']).toEqual({ total: 1, open: 1, lastClosedAt: null, closeSum: 0 })
  })

  it('reads a chat whose item reopened and closed again as a different set', () => {
    const store = BotItemsStore.open(':memory:')
    stores.push(store)
    const a = store.add(input({ title: 'A' }), home).uid
    const b = store.add(input({ title: 'B' }), home).uid
    store.ownerStatus({ uids: [b], to: 'done' }, owner, 2_000)
    store.ownerStatus({ uids: [a], to: 'done' }, owner, 1_000)
    const before = store.chatItemFacts('bot-a')['chat-home']

    // Same count, same latest close: only which closes make up the set changed.
    store.ownerStatus({ uids: [a], to: 'working' }, owner, 1_500)
    store.ownerStatus({ uids: [a], to: 'done' }, owner, 1_500)
    const after = store.chatItemFacts('bot-a')['chat-home']
    expect(after).toMatchObject({ total: 2, open: 0, lastClosedAt: before?.lastClosedAt })
    expect(after?.closeSum).not.toBe(before?.closeSum)
  })
})
