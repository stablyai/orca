import { afterEach, expect, it } from 'vitest'
import type { BotItemBotActor, BotItemOwnerActor } from './bot-items-input'
import { BotItemsStore } from './bot-items-store'

const NOW = 1_800_000_000_000
const AGENT: BotItemBotActor = { kind: 'bot', botId: 'agent', chatId: 'chat' }
const OWNER: BotItemOwnerActor = { kind: 'owner' }

const stores: BotItemsStore[] = []
afterEach(() => stores.splice(0).forEach((store) => store.dispose()))

function item() {
  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  const { uid } = store.add(
    {
      ownerBotId: AGENT.botId,
      chatId: AGENT.chatId,
      source: { kind: 'home', title: null },
      title: 'Export default',
      status: 'working',
      links: []
    },
    AGENT,
    NOW
  )
  const ask = (prompt: string): number => {
    const asked = { questions: [{ prompt, options: [{ label: 'CSV' }, { label: 'JSON' }] }] }
    store.set(uid, { status: 'needs_you', ask: asked }, AGENT, NOW)
    return store.get(uid)!.questionEvent!
  }
  // A chat's answer: bound to its ask, refused unless that ask still waits.
  const answer = (text: string, questionEventId: number, requestId?: string) =>
    store.ownerComment(
      uid,
      text,
      OWNER,
      [],
      NOW,
      requestId,
      questionEventId,
      false,
      [],
      [],
      true
    )
  const ownerComments = () =>
    store.events(uid, 0, 200).filter((event) => event.actor.kind === 'owner' && event.kind === 'commented')
  return { store, uid, ask, answer, ownerComments }
}

it('answers the ask that still waits', () => {
  const { store, uid, ask, answer, ownerComments } = item()
  const asked = ask('CSV or JSON?')
  answer('CSV', asked)
  expect(ownerComments().map((event) => event.data.answers)).toHaveLength(1)
  expect(store.get(uid)?.status).toBe('working')
})

it('refuses an answer to an ask already answered, and writes nothing', () => {
  const { ask, answer, ownerComments } = item()
  const asked = ask('CSV or JSON?')
  answer('CSV', asked)
  expect(() => answer('JSON', asked)).toThrow(/no longer waits/)
  expect(ownerComments()).toHaveLength(1)
})

it('refuses an answer to an ask a newer one replaced', () => {
  const { ask, answer, ownerComments } = item()
  const first = ask('CSV or JSON?')
  ask('Ship it today?')
  expect(() => answer('CSV', first)).toThrow(/no longer waits/)
  expect(ownerComments()).toHaveLength(0)
})

it('refuses an answer once the item is closed', () => {
  const { store, uid, ask, answer, ownerComments } = item()
  const asked = ask('CSV or JSON?')
  store.ownerStatus({ uids: [uid], to: 'done' }, OWNER, NOW)
  expect(() => answer('CSV', asked)).toThrow(/no longer waits/)
  expect(ownerComments()).toHaveLength(0)
})

it('refuses an answer naming no question the item has', () => {
  const { ask, answer, ownerComments } = item()
  ask('CSV or JSON?')
  expect(() => answer('CSV', -1)).toThrow(/no longer waits/)
  expect(ownerComments()).toHaveLength(0)
})

it('returns the answer already made for a retried request, even after it settled the ask', () => {
  const { ask, answer, ownerComments } = item()
  const asked = ask('CSV or JSON?')
  const first = answer('CSV', asked, 'req-1')
  expect(answer('CSV', asked, 'req-1')).toEqual(first)
  expect(ownerComments()).toHaveLength(1)
})
