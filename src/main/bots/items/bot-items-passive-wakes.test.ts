import { afterEach, describe, expect, it } from 'vitest'
import { BOT_ITEM_MAIL_SENDER } from '../../../shared/bots/items/bot-item-mail-sender'
import {
  BOT_IDLE_ITEM_GRACE_MS,
  botActiveWorkSection,
  botItemIdleSinceAt
} from '../chats/bot-active-work'
import { botIdleItemsNote } from './bot-idle-items-note'
import {
  IDLE_BOT_HOME_PASSIVE_ITEM_MAIL_MS,
  isBotHomeChatIdleForPassiveItemMail,
  isPassiveBotItemMailChanges,
  isPassiveBotItemMailRow,
  narrowIdleHomePassiveItemMail
} from './bot-item-passive-wake'
import type { BotItemBotActor, BotItemOwnerActor } from './bot-items-input'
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

  it('defers passive ORCA:ITEMS (status) mail on already-idle (>5m) Bot Home Chats until a real message or turn arrives', () => {
    // Idle >5m detection: >5m settled is idle; <=5m or an open turn is warm.
    expect(
      isBotHomeChatIdleForPassiveItemMail(
        {
          createdAt: NOW - 60_000,
          lastTurn: { state: 'settled', at: NOW - IDLE_BOT_HOME_PASSIVE_ITEM_MAIL_MS - 1 }
        },
        NOW
      )
    ).toBe(true)
    expect(
      isBotHomeChatIdleForPassiveItemMail(
        {
          createdAt: NOW - 60_000,
          lastTurn: { state: 'settled', at: NOW - IDLE_BOT_HOME_PASSIVE_ITEM_MAIL_MS }
        },
        NOW
      )
    ).toBe(false)
    expect(
      isBotHomeChatIdleForPassiveItemMail(
        { createdAt: NOW - 60 * 60_000, lastTurn: { state: 'open', at: NOW - 60 * 60_000 } },
        NOW
      )
    ).toBe(false)

    // Passive vs actionable ORCA:ITEMS change classification.
    expect(isPassiveBotItemMailChanges([{ event: { kind: 'status' } }])).toBe(true)
    expect(
      isPassiveBotItemMailChanges([{ event: { kind: 'linked' } }, { event: { kind: 'edited' } }])
    ).toBe(true)
    expect(isPassiveBotItemMailChanges([{ event: { kind: 'commented' } }])).toBe(false)
    expect(isPassiveBotItemMailChanges([{ event: { kind: 'reassigned' } }])).toBe(false)
    expect(isPassiveBotItemMailChanges([{ event: { kind: 'status' } }], true, false)).toBe(false)

    type TestMailRow = {
      id: string
      from_handle: string
      type: 'status' | 'worker_done'
      payload: string | null
    }
    const passiveRow: TestMailRow = {
      id: 'item-mail-1',
      from_handle: BOT_ITEM_MAIL_SENDER,
      type: 'status',
      payload: JSON.stringify({
        botItems: [{ uid: 'u1', number: 1, eventId: 'e1', kind: 'status' }]
      })
    }
    const commentRow: TestMailRow = {
      id: 'item-mail-2',
      from_handle: BOT_ITEM_MAIL_SENDER,
      type: 'status',
      payload: JSON.stringify({
        botItems: [{ uid: 'u1', number: 1, eventId: 'e2', kind: 'commented' }]
      })
    }
    const workerRow: TestMailRow = {
      id: 'worker-1',
      from_handle: 'dispatch:ctx_1',
      type: 'worker_done',
      payload: null
    }
    const byId = new Map<string, TestMailRow>([
      [passiveRow.id, passiveRow],
      [commentRow.id, commentRow],
      [workerRow.id, workerRow]
    ])

    expect(isPassiveBotItemMailRow(passiveRow)).toBe(true)
    expect(isPassiveBotItemMailRow(commentRow)).toBe(false)

    // Idle >5m Bot Home Chat: passive-only batch is deferred (held: true, zero wake).
    expect(narrowIdleHomePassiveItemMail([passiveRow], (id) => byId.get(id), true)).toEqual({
      messages: [],
      ended: [],
      held: true
    })

    // Warm (<=5m) Bot Home Chat or non-Home Chat: delivers immediately.
    expect(narrowIdleHomePassiveItemMail([passiveRow], (id) => byId.get(id), false)).toEqual({
      messages: [passiveRow],
      ended: []
    })

    // Next real owner comment or worker message releases deferred passive updates in the same batch.
    expect(
      narrowIdleHomePassiveItemMail([passiveRow, commentRow], (id) => byId.get(id), true)
    ).toEqual({
      messages: [passiveRow, commentRow],
      ended: []
    })
    expect(
      narrowIdleHomePassiveItemMail([passiveRow, workerRow], (id) => byId.get(id), true)
    ).toEqual({
      messages: [passiveRow, workerRow],
      ended: []
    })
  })

  it('applies a 10-minute grace period to botIdleItemsNote after activity or worker completion', () => {
    const workerSettledAt = NOW - 5 * 60_000
    const recentlyFinishedWorkerItem = {
      uid: 'item-42',
      number: 42,
      title: 'Verify rollout',
      status: 'working' as const,
      lastActivityAt: NOW - 30 * 60_000,
      lastEventId: 'e10',
      snoozedUntil: null,
      wait: null,
      chat: { id: 'chat-home', kind: 'home' as const, title: 'Home Chat' },
      links: [
        {
          kind: 'dispatch' as const,
          ref: 'ctx_finished',
          latest: null,
          title: 'Worker',
          state: 'completed' as const,
          host: null,
          startedAt: NOW - 30 * 60_000,
          settledAt: workerSettledAt,
          report: null,
          pr: null
        }
      ]
    }

    // Worker settled 5m ago (even though item was created 30m ago): suppressed during 10m grace.
    expect(botItemIdleSinceAt(recentlyFinishedWorkerItem, NOW)).toBe(workerSettledAt)
    const withinGrace = botActiveWorkSection([recentlyFinishedWorkerItem], [], { now: NOW })
    expect(withinGrace.idle).toEqual([])

    // Direct botIdleItemsNote call within 10m grace also suppresses without recording memo.
    const memo = new Map<string, Map<number, string>>()
    const route = (chatId: string) => (chatId === 'chat-home' ? 'sess-home' : null)
    expect(
      botIdleItemsNote(
        memo,
        'sess-home',
        [
          {
            uid: 'item-42',
            number: 42,
            key: 'e10',
            chatId: 'chat-home',
            since: 10,
            idleSinceAt: workerSettledAt
          }
        ],
        route,
        null,
        'set Needs you',
        NOW
      )
    ).toBeNull()
    expect(memo.size).toBe(0)

    // Once 10m have elapsed since worker completion, both botActiveWorkSection and botIdleItemsNote emit.
    const afterGraceNow = workerSettledAt + BOT_IDLE_ITEM_GRACE_MS
    const afterGrace = botActiveWorkSection([recentlyFinishedWorkerItem], [], {
      now: afterGraceNow
    })
    expect(afterGrace.idle).toEqual([
      {
        uid: 'item-42',
        number: 42,
        key: 'e10',
        chatId: 'chat-home',
        since: 0,
        idleSinceAt: workerSettledAt
      }
    ])
    const note = botIdleItemsNote(
      memo,
      'sess-home',
      afterGrace.idle!,
      route,
      null,
      'set Needs you',
      afterGraceNow
    )
    expect(note?.text).toContain('Item 42 is In progress with no live worker or wake-up linked')

    // Newly touched working item with no worker also gets a 10m grace period from lastActivityAt.
    const noWorkerItem = {
      ...recentlyFinishedWorkerItem,
      uid: 'item-43',
      number: 43,
      lastActivityAt: NOW - 9 * 60_000,
      links: []
    }
    expect(botActiveWorkSection([noWorkerItem], [], { now: NOW }).idle).toEqual([])
    expect(
      botActiveWorkSection([noWorkerItem], [], {
        now: noWorkerItem.lastActivityAt + BOT_IDLE_ITEM_GRACE_MS
      }).idle
    ).toHaveLength(1)
  })
})
