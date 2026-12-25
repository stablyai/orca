import { afterEach, describe, expect, it } from 'vitest'
import type { BotItemBotActor, BotItemOwnerActor } from '../bot-items-input'
import { BotItemsStore } from './bot-items-store'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot-1', chatId: 'chat-home' }
const OWNER: BotItemOwnerActor = { kind: 'owner' }
const NOW = 1_700_000_000_000

const stores: BotItemsStore[] = []
afterEach(() => stores.splice(0).forEach((store) => store.dispose()))

function openStore(): BotItemsStore {
  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  return store
}

function addItem(
  store: BotItemsStore,
  links: { kind: 'dispatch' | 'automation' | 'pr' | 'url' | 'file'; ref: string }[] = []
): string {
  return store.add(
    {
      ownerBotId: BOT.botId,
      chatId: BOT.chatId,
      source: { kind: 'home', title: 'Home Chat' },
      title: 'Track rollout',
      status: 'working',
      links
    },
    BOT,
    NOW
  ).uid
}

describe('passive ORCA:ITEMS wake suppression', () => {
  it('suppresses owner done/canceled with no active linked work, and wakes when active linked work or comment is present', () => {
    const store = openStore()
    const noWork = addItem(store, [{ kind: 'pr', ref: 'org/repo#12' }])
    const withDispatch = addItem(store, [{ kind: 'dispatch', ref: 'ctx_live' }])
    const withInactiveDispatch = addItem(store, [{ kind: 'dispatch', ref: 'ctx_done' }])
    const withAutomation = addItem(store, [{ kind: 'automation', ref: 'auto_live' }])

    // No dispatch/automation links: passive close records Activity, woke === false, zero mail.
    const doneNoWork = store.ownerStatus({ uids: [noWork], to: 'done' }, OWNER, NOW + 1)
    expect(doneNoWork.items).toEqual([{ uid: noWork, eventId: expect.any(Number), woke: false }])
    expect(store.get(noWork)?.status).toBe('done')
    expect(store.events(noWork, 0, 20).at(-1)).toMatchObject({
      kind: 'status',
      data: { from: 'working', to: 'done' }
    })
    expect(store.owedMail(0).mails).toEqual([])

    // Reopening a closed bot-assigned item still wakes.
    const reopened = store.ownerStatus({ uids: [noWork], to: 'working' }, OWNER, NOW + 2)
    expect(reopened.items).toEqual([{ uid: noWork, eventId: expect.any(Number), woke: true }])
    expect(store.owedMail(0).mails).toHaveLength(1)
    store.markMailSent(store.owedMail(0).mails[0]!.changes.map(({ event }) => event.id))

    // Canceled without active work is also passive.
    const canceledNoWork = store.ownerStatus(
      { uids: [noWork], to: 'canceled', reason: 'Superseded' },
      OWNER,
      NOW + 3
    )
    expect(canceledNoWork.items).toEqual([
      { uid: noWork, eventId: expect.any(Number), woke: false }
    ])
    expect(store.owedMail(0).mails).toEqual([])

    // Verified-inactive dispatch link is passive on close.
    const closedInactive = store.ownerStatus(
      {
        uids: [withInactiveDispatch],
        to: 'done',
        inactiveWorkLinks: { [withInactiveDispatch]: ['dispatch:ctx_done'] }
      },
      OWNER,
      NOW + 4
    )
    expect(closedInactive.items).toEqual([
      { uid: withInactiveDispatch, eventId: expect.any(Number), woke: false }
    ])
    expect(store.owedMail(0).mails).toEqual([])

    // Live / unverified dispatch link STILL wakes on close (fail-closed).
    const closedLiveDispatch = store.ownerStatus(
      { uids: [withDispatch], to: 'canceled', reason: 'Stop work' },
      OWNER,
      NOW + 5
    )
    expect(closedLiveDispatch.items).toEqual([
      { uid: withDispatch, eventId: expect.any(Number), woke: true }
    ])
    expect(store.owedMail(0).mails).toHaveLength(1)
    store.markMailSent(store.owedMail(0).mails[0]!.changes.map(({ event }) => event.id))

    // Live / unverified automation link STILL wakes on close.
    const closedLiveAuto = store.ownerStatus({ uids: [withAutomation], to: 'done' }, OWNER, NOW + 6)
    expect(closedLiveAuto.items).toEqual([
      { uid: withAutomation, eventId: expect.any(Number), woke: true }
    ])
    expect(store.owedMail(0).mails).toHaveLength(1)
  })
})
