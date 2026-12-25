import { afterEach, expect, it } from 'vitest'
import type { BotItemBotActor, BotItemOwnerActor } from '../bot-items-input'
import { BotItemsStore } from './bot-items-store'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot', chatId: 'home' }
const OWNER: BotItemOwnerActor = { kind: 'owner' }
const stores: BotItemsStore[] = []
afterEach(() => stores.splice(0).forEach((store) => store.dispose()))

function openItem(): { store: BotItemsStore; uid: string } {
  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  const { uid } = store.add(
    {
      ownerBotId: BOT.botId,
      chatId: BOT.chatId,
      source: { kind: 'home', title: null },
      title: 'Ship it',
      status: 'working',
      links: []
    },
    BOT
  )
  return { store, uid }
}

it('lets the owner rename an item, records the edit, and owes the chat a mail', () => {
  const { store, uid } = openItem()
  const before = store.get(uid)!
  const result = store.ownerEdit(uid, '  Ship the dialog  ', OWNER, before.version)
  const item = store.get(uid)!
  expect(result.unchanged).toBeUndefined()
  expect(item.title).toBe('Ship the dialog')
  expect(item.version).toBe(before.version + 1)
  const event = store.events(uid, before.lastEventId, 1)[0]!
  expect(event.kind).toBe('edited')
  expect(event.actor).toEqual(OWNER)
  expect(event.data).toEqual({
    fields: { title: { from: 'Ship it', to: 'Ship the dialog' } }
  })
  expect(store.owedMail(0).mails).toHaveLength(1)
})

it('refuses an empty title and a rename that lost the version race', () => {
  const { store, uid } = openItem()
  const version = store.get(uid)!.version
  expect(() => store.ownerEdit(uid, '   ', OWNER, version)).toThrow(/needs a title/)
  store.ownerEdit(uid, 'First', OWNER, version)
  expect(() => store.ownerEdit(uid, 'Second', OWNER, version)).toThrow(/changed since you looked/)
  expect(store.get(uid)!.title).toBe('First')
})
