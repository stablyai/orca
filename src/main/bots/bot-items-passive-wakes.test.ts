import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotItemBotActor, BotItemOwnerActor } from './bot-items-input'
import { BotItemLinkJoin } from './bot-items-link-join'
import { BotItemsStore } from './bot-items-store'
import { BOT_ITEMS_OWNER_METHODS } from '../runtime/rpc/methods/bots-items-owner-methods'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot-1', chatId: 'chat-home' }
const OTHER_CHAT: BotItemBotActor = { kind: 'bot', botId: 'bot-1', chatId: 'chat-side' }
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
  it('suppresses repeated waiting->waiting note-only updates while keeping Activity and waking on first wait or mixed comment', () => {
    const store = openStore()
    const uid = addItem(store)

    // First -> waiting still wakes.
    const first = store.ownerStatus({ uids: [uid], to: 'waiting', note: 'CI' }, OWNER, NOW + 1)
    expect(first.items).toEqual([{ uid, eventId: expect.any(Number), woke: true }])
    const firstMails = store.owedMail(0).mails
    expect(firstMails).toHaveLength(1)
    store.markMailSent(firstMails[0]!.changes.map(({ event }) => event.id))

    // Repeated waiting -> waiting note-only update records Activity, updates wait note, owes no mail, woke === false.
    const repeated = store.ownerStatus(
      { uids: [uid], to: 'waiting', note: 'CI + staging' },
      OWNER,
      NOW + 2
    )
    expect(repeated.items).toEqual([{ uid, eventId: expect.any(Number), woke: false }])
    expect(store.owedMail(0).mails).toEqual([])
    expect(store.events(uid, 0, 20).at(-1)).toMatchObject({
      kind: 'status',
      data: { from: 'waiting', to: 'waiting', note: 'CI + staging' }
    })

    // Bot set() from another chat on repeated waiting -> waiting note-only also owes no mail.
    const botRepeated = store.set(
      uid,
      { status: 'waiting', note: 'CI + staging + QA' },
      OTHER_CHAT,
      NOW + 3
    )
    expect(botRepeated.eventId).not.toBeNull()
    expect(store.owedMail(0).mails).toEqual([])

    // Mixed write (waiting -> waiting + comment) still wakes.
    const mixed = store.ownerStatus(
      { uids: [uid], to: 'waiting', note: 'Release window', comment: 'Ping me when green' },
      OWNER,
      NOW + 4
    )
    expect(mixed.items).toEqual([{ uid, eventId: expect.any(Number), woke: true }])
    expect(store.owedMail(0).mails).toHaveLength(1)
    expect(store.owedMail(0).mails[0]!.changes.map(({ event }) => event.kind)).toEqual([
      'commented',
      'status'
    ])
  })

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

  it('suppresses passive non-comment moves on owner-assigned items while preserving comments, reassignments, and active-work closes', () => {
    const store = openStore()
    const uid = addItem(store)
    store.reassign(uid, { kind: 'owner' }, OWNER, {}, NOW + 1)
    expect(store.owedMail(0).mails).toEqual([])

    // Non-comment status moves on owner-assigned item record Activity without waking.
    const toPlanned = store.ownerStatus({ uids: [uid], to: 'planned' }, OWNER, NOW + 2)
    expect(toPlanned.items).toEqual([{ uid, eventId: expect.any(Number), woke: false }])
    const toWaiting = store.ownerStatus(
      { uids: [uid], to: 'waiting', note: 'My own review' },
      OWNER,
      NOW + 3
    )
    expect(toWaiting.items).toEqual([{ uid, eventId: expect.any(Number), woke: false }])
    expect(store.owedMail(0).mails).toEqual([])

    // Owner comment on owner-assigned item STILL wakes.
    store.ownerComment(uid, 'Please take a look', OWNER, [], NOW + 4)
    expect(store.owedMail(0).mails).toHaveLength(1)
    store.markMailSent(store.owedMail(0).mails[0]!.changes.map(({ event }) => event.id))

    // Reassigning back to the bot STILL wakes.
    store.reassign(
      uid,
      { kind: 'bot', botId: BOT.botId, name: 'Bot', chatId: BOT.chatId },
      OWNER,
      {},
      NOW + 5
    )
    expect(store.owedMail(0).mails).toHaveLength(1)
    store.markMailSent(store.owedMail(0).mails[0]!.changes.map(({ event }) => event.id))

    // Closing an owner-assigned item with active linked work STILL wakes so the bot stops it.
    const ownedWithWork = addItem(store, [{ kind: 'dispatch', ref: 'ctx_owned_live' }])
    store.reassign(ownedWithWork, { kind: 'owner' }, OWNER, {}, NOW + 6)
    const closedOwned = store.ownerStatus({ uids: [ownedWithWork], to: 'canceled' }, OWNER, NOW + 7)
    expect(closedOwned.items).toEqual([
      { uid: ownedWithWork, eventId: expect.any(Number), woke: true }
    ])
    expect(store.owedMail(0).mails).toHaveLength(1)
  })

  it('bots.items.owner.status checks live dispatches and automations before suppressing close wakes', async () => {
    const store = openStore()
    const activeDispatchUid = addItem(store, [{ kind: 'dispatch', ref: 'ctx_running' }])
    const doneDispatchUid = addItem(store, [{ kind: 'dispatch', ref: 'ctx_finished' }])
    const activeAutoUid = addItem(store, [{ kind: 'automation', ref: 'auto_on' }])
    const disabledAutoUid = addItem(store, [{ kind: 'automation', ref: 'auto_off' }])

    const workRuntime = {
      getOrchestrationDb: () => null
    }
    const join = new BotItemLinkJoin(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readLinkedWorkers is stubbed directly below.
      workRuntime as never,
      () => ({ pr: {}, issue: {} }),
      () => [
        { id: 'auto_on', name: 'Wait CI', enabled: true, on: [] },
        { id: 'auto_off', name: 'Old Wait', enabled: false, on: [] }
      ]
    )
    vi.spyOn(join, 'readLinkedWorkers').mockResolvedValue(
      new Map([
        [
          'ctx_running',
          {
            worker: {
              dispatchId: 'ctx_running',
              taskId: 'task_running',
              agent: null,
              title: 'Runner',
              state: 'working',
              stopped: false,
              startFailed: false,
              host: 'local',
              hostName: null,
              worktreeId: null,
              startedAt: NOW,
              settledAt: null
            },
            pr: null,
            report: null,
            reason: null
          }
        ],
        [
          'ctx_finished',
          {
            worker: {
              dispatchId: 'ctx_finished',
              taskId: 'task_finished',
              agent: null,
              title: 'Done worker',
              state: 'completed',
              stopped: false,
              startFailed: false,
              host: 'local',
              hostName: null,
              worktreeId: null,
              startedAt: NOW,
              settledAt: NOW + 1
            },
            pr: null,
            report: null,
            reason: null
          }
        ]
      ])
    )

    const statusMethod = BOT_ITEMS_OWNER_METHODS.find(
      (method) => method.name === 'bots.items.owner.status'
    )!
    const sendOwedMail = vi.fn(async () => {})
    const result = await statusMethod.handler(
      {
        botId: BOT.botId,
        items: [activeDispatchUid, doneDispatchUid, activeAutoUid, disabledAutoUid],
        status: 'done'
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only caller, runtime.botItems, and runtime.bots.
      {
        caller: 'local',
        runtime: {
          botItems: {
            store: () => store,
            join,
            changed: vi.fn(),
            sendOwedMail
          },
          bots: { assertEnabled: () => {}, list: () => [] }
        }
      } as never
    )

    expect(result.items.map(({ uid, woke }) => ({ uid, woke }))).toEqual([
      { uid: activeDispatchUid, woke: true },
      { uid: doneDispatchUid, woke: false },
      { uid: activeAutoUid, woke: true },
      { uid: disabledAutoUid, woke: false }
    ])
    const owedUids = store.owedMail(0).mails.flatMap((mail) => mail.changes.map((c) => c.item.uid))
    expect(owedUids).toEqual([activeDispatchUid, activeAutoUid])
  })
})
