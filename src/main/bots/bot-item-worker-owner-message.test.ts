import { afterEach, expect, it } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import { ensureKeptWaitingAsks } from './bot-item-waiting-ask-keep'
import { noteOwnerMessageToItemWorker } from './bot-item-worker-owner-message'
import type { BotItemBotActor } from './bot-items-input'
import { botItemChangeMail } from './bot-items-mail-text'
import { migrateBotItems } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'

// The owner may answer an item's question in the worker started for it instead of on the item. The
// item's chat must hear what they told the worker, or the item stays Needs you forever.

const NOW = 1_800_000_000_000
const BOT: BotItemBotActor = { kind: 'bot', botId: 'agent', chatId: 'home-chat' }
const DISPATCH = 'ctx_worker'

const stores: BotItemsStore[] = []
afterEach(() => stores.splice(0).forEach((store) => store.dispose()))

function linkedItem(needsYou: boolean) {
  const db = new SyncDatabase(':memory:')
  migrateBotItems(db)
  ensureKeptWaitingAsks(db)
  const store = new BotItemsStore(db, false)
  stores.push(store)
  const { uid } = store.add(
    {
      ownerBotId: BOT.botId,
      chatId: BOT.chatId,
      source: { kind: 'home', title: null },
      title: 'Compare the PPT tools',
      status: 'working',
      links: [{ kind: 'dispatch', ref: DISPATCH }]
    },
    BOT,
    NOW
  )
  if (needsYou) {
    const ask = {
      questions: [{ prompt: 'Go on with the next step?', options: [{ label: 'Yes' }] }]
    }
    store.set(uid, { status: 'needs_you', ask }, BOT, NOW)
  }
  store.markMailSent(
    store.owedMail(0).mails.flatMap((mail) => mail.changes.map(({ event }) => event.id))
  )
  return { store, uid }
}

// The store as the main side reaches it: every call answered asynchronously.
const remote = (store: BotItemsStore) => ({
  itemsLinking: async (...args: Parameters<BotItemsStore['itemsLinking']>) =>
    store.itemsLinking(...args),
  get: async (uid: string) => store.get(uid),
  orcaComment: async (...args: Parameters<BotItemsStore['orcaComment']>) =>
    store.orcaComment(...args)
})

const ownerTyped = (text: string) => ({
  blocks: [{ type: 'text' as const, text }],
  typedBy: { by: 'host' as const }
})

it("mails the item's chat what the owner told its worker while the item asks", async () => {
  const { store, uid } = linkedItem(true)
  const { noted } = await noteOwnerMessageToItemWorker(
    remote(store),
    [DISPATCH],
    ownerTyped('Yes, go ahead and open the PR.')
  )
  expect(noted.map((item) => item.uid)).toEqual([uid])
  expect(store.get(uid)?.status).toBe('needs_you')
  const [mail] = store.owedMail(0).mails
  expect(mail?.chatId).toBe(BOT.chatId)
  const body = botItemChangeMail(mail!.changes)?.body ?? ''
  expect(body).toContain('Yes, go ahead and open the PR.')
  expect(body).toContain("--comment 'You said to the worker:")
})

it('mails nothing for agent mail, or for an item not in Needs you', async () => {
  const asking = linkedItem(true)
  const from = { kind: 'agent' as const, senders: [], orchestration: null }
  const fromAgent = { ...ownerTyped('Report back.'), from }
  const agentMail = await noteOwnerMessageToItemWorker(remote(asking.store), [DISPATCH], fromAgent)
  expect(agentMail.noted).toEqual([])
  const working = linkedItem(false)
  const notAsking = await noteOwnerMessageToItemWorker(
    remote(working.store),
    [DISPATCH],
    ownerTyped('ok')
  )
  expect(notAsking.noted).toEqual([])
  expect(asking.store.owedMail(0).mails).toEqual([])
  expect(working.store.owedMail(0).mails).toEqual([])
})

it('wakes the chat once per ask, however many messages the owner sends the worker', async () => {
  const { store, uid } = linkedItem(true)
  const tell = async (text: string) =>
    (await noteOwnerMessageToItemWorker(remote(store), [DISPATCH], ownerTyped(text))).noted
  expect(await tell('Yes.')).toHaveLength(1)
  expect(await tell('Also add a test.')).toEqual([])
  const ask = { questions: [{ prompt: 'Merge it?', options: [{ label: 'Yes' }] }] }
  store.set(uid, { status: 'needs_you', ask }, BOT, NOW)
  expect(await tell('Merge it.')).toHaveLength(1)
  const told = store.events(uid, 0, 200).filter((event) => event.actor.kind === 'orca')
  expect(told.map((event) => event.data.text)).toEqual(['Yes.', 'Merge it.'])
})

it('adds one line when two worker chats hand over at once', async () => {
  const { store, uid } = linkedItem(true)
  const tell = (text: string) =>
    noteOwnerMessageToItemWorker(remote(store), [DISPATCH], ownerTyped(text))
  await Promise.all([tell('Yes.'), tell('Yes, go.')])
  expect(store.events(uid, 0, 200).filter((event) => event.actor.kind === 'orca')).toHaveLength(1)
})

it("skips a line for an ask replaced after the read, so the new ask's first message still goes", async () => {
  const { store, uid } = linkedItem(true)
  const stale = store.get(uid)!
  const ask = { questions: [{ prompt: 'Merge it?', options: [{ label: 'Yes' }] }] }
  store.set(uid, { status: 'needs_you', ask }, BOT, NOW)
  const readBeforeNewAsk = { ...remote(store), get: async () => stale }
  const late = await noteOwnerMessageToItemWorker(readBeforeNewAsk, [DISPATCH], ownerTyped('Yes.'))
  expect(late.noted).toEqual([])
  const next = await noteOwnerMessageToItemWorker(remote(store), [DISPATCH], ownerTyped('Merge.'))
  expect(next.noted.map((item) => item.uid)).toEqual([uid])
})

it('notes the first message again once a partly answered ask is back in Needs you', async () => {
  const { store, uid } = linkedItem(false)
  const prompts = ['Use these hosts?', 'Go ahead?']
  const ask = { questions: prompts.map((prompt) => ({ prompt, options: [{ label: 'Yes' }] })) }
  store.set(uid, { status: 'needs_you', ask }, BOT, NOW)
  const tell = async (text: string) =>
    (await noteOwnerMessageToItemWorker(remote(store), [DISPATCH], ownerTyped(text))).noted
  expect(await tell('Yes to the hosts.')).toHaveLength(1)
  const asked = store.get(uid)!.questionEvent!
  store.ownerComment(uid, 'Use these hosts? → Yes', { kind: 'owner' }, [], NOW, undefined, asked)
  store.set(uid, { status: 'needs_you' }, BOT, NOW)
  expect(store.get(uid)).toMatchObject({ status: 'needs_you', questionEvent: null })
  expect(await tell('Go ahead.')).toHaveLength(1)
})
