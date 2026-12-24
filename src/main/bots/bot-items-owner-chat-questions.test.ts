import { afterEach, expect, it } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import { ensureKeptWaitingAsks } from './bot-item-waiting-ask-keep'
import type { BotItemBotActor, BotItemOwnerActor } from './bot-items-input'
import { migrateBotItems } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'

// A bot chat's open async question rides the item ask it makes; the owner's answer to that ask, or to
// a later ask that replaced it, names the question so the chat can settle it.

const NOW = 1_800_000_000_000
const CHAT: BotItemBotActor = { kind: 'bot', botId: 'agent', chatId: 'chat' }
const SIBLING: BotItemBotActor = { kind: 'bot', botId: 'agent', chatId: 'sibling' }
const OWNER: BotItemOwnerActor = { kind: 'owner' }
const ASK = { questions: [{ prompt: 'Signed in yet?', options: [] }] }
const TWO = {
  questions: [
    { prompt: 'Merge it?', options: [] },
    { prompt: 'Tell the team?', options: [] }
  ]
}

const stores: BotItemsStore[] = []
afterEach(() => stores.splice(0).forEach((store) => store.dispose()))

function item() {
  const db = new SyncDatabase(':memory:')
  migrateBotItems(db)
  ensureKeptWaitingAsks(db)
  const store = new BotItemsStore(db, false)
  stores.push(store)
  const { uid } = store.add(
    {
      ownerBotId: CHAT.botId,
      chatId: CHAT.chatId,
      source: { kind: 'home', title: null },
      title: 'Daily research',
      status: 'working',
      links: []
    },
    CHAT,
    NOW
  )
  const ask = (actor: BotItemBotActor, itemId?: string, asked = ASK) =>
    store.set(
      uid,
      {
        status: 'needs_you',
        ask: asked,
        ...(itemId ? { chatQuestion: { sessionId: actor.chatId, itemId } } : {})
      },
      actor,
      NOW
    )
  const comment = (text: string, plain = false) => {
    const { eventId } = store.ownerComment(uid, text, OWNER, [], NOW, undefined, undefined, plain)
    return store.events(uid, 0, 200).find((event) => event.id === eventId)?.data.chatQuestions
  }
  return { store, uid, ask, comment }
}

it('names the chat question an answered ask carried', () => {
  const { ask, comment } = item()
  ask(CHAT, 'row-1')
  expect(comment('Done')).toEqual([{ sessionId: 'chat', itemId: 'row-1' }])
})

it("names a replaced ask's chat question when the owner answers the newer ask", () => {
  const { ask, comment } = item()
  ask(CHAT, 'row-1')
  ask(SIBLING)
  expect(comment('Retry later')).toEqual([{ sessionId: 'chat', itemId: 'row-1' }])
})

it('names only the asks since the previous answer, oldest first', () => {
  const { ask, comment } = item()
  ask(SIBLING, 'row-1')
  comment('Yes')
  ask(CHAT, 'row-2')
  ask(CHAT, 'row-3')
  expect(comment('No')).toEqual([
    { sessionId: 'chat', itemId: 'row-2' },
    { sessionId: 'chat', itemId: 'row-3' }
  ])
})

it('names no question of an ask a move without an answer ended, though a later ask came', () => {
  const { store, uid, ask, comment } = item()
  ask(CHAT, 'row-1')
  store.ownerStatus({ uids: [uid], to: 'working' }, OWNER, NOW)
  ask(SIBLING)
  expect(comment('Yes')).toBeUndefined()
})

it('names nothing for a plain comment or an ask that carried no question', () => {
  const plain = item()
  plain.ask(CHAT, 'row-1')
  expect(plain.comment('Looking', true)).toBeUndefined()
  const bare = item()
  bare.ask(CHAT)
  expect(bare.comment('Yes')).toBeUndefined()
})

it('names a set of questions only with the answer that leaves none open', () => {
  const { ask, comment } = item()
  ask(CHAT, 'row-1', TWO)
  expect(comment('Merge it? → Yes')).toBeUndefined()
  expect(comment('Tell the team? → No')).toEqual([{ sessionId: 'chat', itemId: 'row-1' }])
})

it('names a partly answered set once a later ask replaced it and is answered', () => {
  const { ask, comment } = item()
  ask(CHAT, 'row-1', TWO)
  comment('Merge it? → Yes')
  ask(SIBLING)
  expect(comment('Done')).toEqual([{ sessionId: 'chat', itemId: 'row-1' }])
})
