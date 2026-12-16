import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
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
  it('rejects comments and rolls back Waiting and Snooze batches if a resolved item changes bots', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const store = openStore()
    const uids = [addItem(store), addItem(store)]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a rejected write needs only the owner gate and the real store.
    const context = {
      caller: 'local',
      runtime: { bots: { assertEnabled: () => {} }, botItems: { store: () => store } }
    } as never
    const status = BOT_ITEMS_OWNER_METHODS.find((m) => m.name === 'bots.items.owner.status')!
    const snooze = BOT_ITEMS_OWNER_METHODS.find((m) => m.name === 'bots.items.owner.snooze')!
    const comment = BOT_ITEMS_OWNER_METHODS.find((m) => m.name === 'bots.items.owner.comment')!
    const posting = comment.handler({ item: uids[1]!, text: 'Private reply' }, context)
    const waiting = status.handler(
      { botId: BOT.botId, items: uids, status: 'waiting', note: 'Private note' },
      context
    )
    const hiding = snooze.handler(
      {
        botId: BOT.botId,
        items: uids.map((item) => ({ item, othersLastEventId: 'e2' })),
        until: NOW + 60_000
      },
      context
    )
    // The handlers have read the original rows and yielded before entering their transactions.
    store.reassign(uids[1]!, { kind: 'bot', botId: 'bot-2', name: 'Release' }, OWNER)
    await expect(posting).rejects.toMatchObject({ code: 'not_found' })
    await expect(waiting).rejects.toMatchObject({ code: 'not_found' })
    await expect(hiding).rejects.toMatchObject({ code: 'not_found' })
    for (const uid of uids) {
      expect(store.get(uid)).toMatchObject({ status: 'working', snoozedUntil: null })
    }
    expect(store.owedMail(0).mails.flatMap((m) => m.changes.map((c) => c.event.kind))).toEqual([
      'reassigned'
    ])
  })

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

  it('bots.items.owner.status closes items with no work links in one resolve + one write without viewRows or live-link lookup', async () => {
    const store = openStore()
    const bigDescription = 'x'.repeat(20_000)
    const uids = Array.from(
      { length: 5 },
      (_, index) =>
        store.add(
          {
            ownerBotId: BOT.botId,
            chatId: BOT.chatId,
            source: { kind: 'home', title: 'Home Chat' },
            title: `Item ${index + 1}`,
            description: bigDescription,
            status: 'working',
            links: index === 0 ? [{ kind: 'pr', ref: 'org/repo#42' }] : []
          },
          BOT,
          NOW + index
        ).uid
    )
    const firstNumber = String(store.get(uids[0]!)!.number)
    const calledOps: string[] = []
    const trackedStore = new Proxy(store, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver)
        if (typeof value === 'function' && typeof prop === 'string') {
          return (...args: unknown[]) => {
            calledOps.push(prop)
            return value.apply(target, args)
          }
        }
        return value
      }
    })

    const join = new BotItemLinkJoin(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readCloseGuardLinkViews is spied on below.
      { getOrchestrationDb: () => null } as never,
      () => ({ pr: {}, issue: {} }),
      () => []
    )
    const closeGuardSpy = vi.spyOn(join, 'readCloseGuardLinkViews')
    const statusMethod = BOT_ITEMS_OWNER_METHODS.find(
      (method) => method.name === 'bots.items.owner.status'
    )!

    const result = await statusMethod.handler(
      {
        botId: BOT.botId,
        items: [firstNumber, ...uids.slice(1)],
        status: 'done'
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only caller, runtime.botItems, and runtime.bots.
      {
        caller: 'local',
        runtime: {
          botItems: {
            store: () => trackedStore,
            join,
            changed: vi.fn(),
            sendOwedMail: vi.fn(async () => {})
          },
          bots: { assertEnabled: () => {}, list: () => [] }
        }
      } as never
    )

    expect(calledOps).toEqual(['ownerStatusTargets', 'ownerStatus'])
    expect(closeGuardSpy).not.toHaveBeenCalled()
    expect(result.items.every((entry) => entry.woke === false)).toBe(true)
    expect(store.owedMail(0).mails).toEqual([])
  })

  it('bots.items.owner.status closes items with work links without viewRows, fails closed on lookup errors, and skips work checks on commented closes', async () => {
    const store = openStore()
    const bigDescription = 'y'.repeat(20_000)
    const inactiveUid = store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Inactive work',
        description: bigDescription,
        status: 'working',
        links: [
          { kind: 'dispatch', ref: 'ctx_done' },
          { kind: 'pr', ref: 'org/repo#99' }
        ]
      },
      BOT,
      NOW
    ).uid
    const activeUid = store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Active work',
        description: bigDescription,
        status: 'working',
        links: [{ kind: 'automation', ref: 'auto_on' }]
      },
      BOT,
      NOW + 1
    ).uid
    const errorUid = addItem(store, [{ kind: 'dispatch', ref: 'ctx_err' }])
    const commentedUid = addItem(store, [{ kind: 'dispatch', ref: 'ctx_commented' }])

    const targets = store.ownerStatusTargets([inactiveUid, activeUid], true)
    expect(targets.items.every((item) => !('description' in item))).toBe(true)
    expect(targets.workLinks.map((link) => `${link.kind}:${link.ref}`)).toEqual([
      'dispatch:ctx_done',
      'automation:auto_on'
    ])

    const calledOps: string[] = []
    const trackedStore = new Proxy(store, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver)
        if (typeof value === 'function' && typeof prop === 'string') {
          return (...args: unknown[]) => {
            calledOps.push(prop)
            return value.apply(target, args)
          }
        }
        return value
      }
    })

    const join = new BotItemLinkJoin(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readCloseGuardLinkViews is stubbed directly below.
      { getOrchestrationDb: () => null } as never,
      () => ({ pr: {}, issue: {} }),
      () => []
    )
    const closeGuardSpy = vi.spyOn(join, 'readCloseGuardLinkViews').mockResolvedValueOnce([
      {
        kind: 'dispatch',
        ref: 'ctx_done',
        latest: null,
        title: 'Done worker',
        state: 'completed',
        host: null,
        startedAt: NOW,
        settledAt: NOW + 1,
        report: null,
        reason: null,
        pr: null
      },
      {
        kind: 'automation',
        ref: 'auto_on',
        name: 'Wait CI',
        active: true
      }
    ])

    const statusMethod = BOT_ITEMS_OWNER_METHODS.find(
      (method) => method.name === 'bots.items.owner.status'
    )!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only caller, runtime.botItems, and runtime.bots.
    const ctx = {
      caller: 'local',
      runtime: {
        botItems: {
          store: () => trackedStore,
          join,
          changed: vi.fn(),
          sendOwedMail: vi.fn(async () => {})
        },
        bots: { assertEnabled: () => {}, list: () => [] }
      }
    } as never

    // Commentless close: reads only dispatch/automation links in the same resolve call, never viewRows.
    const closeResult = await statusMethod.handler(
      { botId: BOT.botId, items: [inactiveUid, activeUid], status: 'canceled' },
      ctx
    )
    expect(calledOps).toEqual(['ownerStatusTargets', 'ownerStatus'])
    expect(closeGuardSpy).toHaveBeenCalledTimes(1)
    expect(closeGuardSpy.mock.calls[0]![0].map((link) => `${link.kind}:${link.ref}`)).toEqual([
      'dispatch:ctx_done',
      'automation:auto_on'
    ])
    expect(closeResult.items.map(({ uid, woke }) => ({ uid, woke }))).toEqual([
      { uid: inactiveUid, woke: false },
      { uid: activeUid, woke: true }
    ])

    // Lookup error fails closed and still wakes the bot.
    calledOps.length = 0
    closeGuardSpy.mockRejectedValueOnce(new Error('orchestration db busy'))
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const errorResult = await statusMethod.handler(
        { botId: BOT.botId, items: [errorUid], status: 'done' },
        ctx
      )
      expect(calledOps).toEqual(['ownerStatusTargets', 'ownerStatus'])
      expect(errorResult.items).toEqual([
        { uid: errorUid, eventId: expect.any(String), woke: true }
      ])
    } finally {
      warnSpy.mockRestore()
    }

    // Commented close skips work-link lookup completely and wakes the bot.
    calledOps.length = 0
    closeGuardSpy.mockClear()
    const commentedResult = await statusMethod.handler(
      { botId: BOT.botId, items: [commentedUid], status: 'done', comment: 'Wrapping up' },
      ctx
    )
    expect(calledOps).toEqual(['ownerStatusTargets', 'ownerStatus'])
    expect(closeGuardSpy).not.toHaveBeenCalled()
    expect(commentedResult.items).toEqual([
      { uid: commentedUid, eventId: expect.any(String), woke: true }
    ])
  })
})
