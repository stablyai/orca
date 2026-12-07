import { afterEach, describe, expect, it } from 'vitest'
import { makeTestBotItem } from '../../shared/bots/bot-item.test-fixture'
import { botItemHasLiveWake, isBotItemStale } from '../../shared/bots/bot-items'
import type { BotWorkerSummary } from '../../shared/bots/bot-work-list'
import { NOTHING_LIVE_KEY, botActiveWorkSection } from './bot-active-work'
import { readBotActiveWork } from './bot-active-work-read'
import type { BotItemBotActor, BotItemOwnerActor } from './bot-items-input'
import type { BotItemRecord } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'
import { lookAroundIdleItemFacts } from './bot-look-around-prompt'

const DAY = 24 * 60 * 60_000
const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot-1', chatId: 'home' }
const OWNER: BotItemOwnerActor = { kind: 'owner' }

const runningWorker = (dispatchId: string): BotWorkerSummary => ({
  id: `work-${dispatchId}`,
  dispatchId,
  title: 'Run checks',
  agent: null,
  state: 'working',
  workspace: null,
  server: null,
  pr: null,
  startedAt: 0,
  source: { source: 'app', title: null }
})

describe('bot item stale clock and surfacing', () => {
  const stores: BotItemsStore[] = []
  afterEach(() => stores.splice(0).forEach((store) => store.dispose()))

  function openStore(): BotItemsStore {
    const store = BotItemsStore.open(':memory:')
    stores.push(store)
    return store
  }

  it('keeps lastActivityAt unchanged on Orca events and moves it on bot events', () => {
    const store = openStore()
    const t0 = 1_000_000
    const { uid } = store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: null },
        title: 'Watch deploy',
        status: 'working',
        links: [{ kind: 'automation', ref: 'auto-1' }]
      },
      BOT,
      t0
    )
    const before = store.get(uid)!

    store.orcaComment(uid, 'Started in terminal', 'terminal-fallback', t0 + DAY)
    store.waitEnded(
      { id: 'auto-1', name: 'CI', ending: { kind: 'expired', at: t0 + 2 * DAY } },
      t0 + 2 * DAY
    )
    store.usageLimitWait(uid, 'Resets at 9:00 AM', t0 + 3 * DAY)

    const afterOrca = store.get(uid)!
    expect(afterOrca.lastActivityAt).toBe(t0)
    expect(afterOrca.version).toBe(before.version + 3)
    expect(afterOrca.updatedAt).toBe(t0 + 3 * DAY)
    expect(afterOrca.lastEventId).toBeGreaterThan(before.lastEventId)

    store.comment(uid, 'Checking on this', BOT, [], t0 + 4 * DAY)
    expect(store.get(uid)!.lastActivityAt).toBe(t0 + 4 * DAY)
  })

  it('treats an active linked automation as a live wake that prevents staleness', () => {
    const now = 20 * DAY
    const base = { status: 'waiting' as const, lastActivityAt: now - 7 * DAY }
    const activeWait = makeTestBotItem(1, {
      ...base,
      links: [{ kind: 'automation', ref: 'auto-1', name: 'CI', active: true }]
    })
    const endedWait = makeTestBotItem(2, {
      ...base,
      links: [{ kind: 'automation', ref: 'auto-1', name: 'CI', active: false }]
    })

    expect(botItemHasLiveWake(activeWait)).toBe(true)
    expect(isBotItemStale(activeWait, 5, now)).toBe(false)
    expect(botItemHasLiveWake(endedWait)).toBe(false)
    expect(isBotItemStale(endedWait, 5, now)).toBe(true)
  })

  it('surfaces stale items, keeps fresh Planned quiet, preserves NOTHING_LIVE_KEY and linked workers', () => {
    const now = 30 * DAY
    const working = makeTestBotItem(1, {
      status: 'working',
      title: 'Fix auth',
      lastActivityAt: now - 5 * DAY
    })
    const waitingActive = makeTestBotItem(2, {
      status: 'waiting',
      title: 'Await CI',
      lastActivityAt: now - 6 * DAY,
      links: [{ kind: 'automation', ref: 'auto-1', name: 'CI', active: true }]
    })
    const waitingStale = makeTestBotItem(3, {
      status: 'waiting',
      title: 'Await vendor',
      wait: { text: 'Vendor reply', at: now - 8 * DAY },
      lastActivityAt: now - 8 * DAY
    })
    const plannedFresh = makeTestBotItem(4, {
      status: 'planned',
      title: 'Fresh backlog',
      lastActivityAt: now - 2 * DAY,
      links: [
        {
          kind: 'dispatch',
          ref: 'ctx_planned_worker',
          latest: null,
          title: 'Run checks',
          state: 'working',
          host: null,
          startedAt: 0,
          settledAt: null,
          report: null,
          pr: null
        }
      ]
    })
    const plannedOlder = makeTestBotItem(5, {
      status: 'planned',
      title: 'Oldest backlog',
      lastActivityAt: now - 20 * DAY
    })
    const plannedStale = makeTestBotItem(6, {
      status: 'planned',
      title: 'Older backlog',
      lastActivityAt: now - 16 * DAY
    })
    const all = [working, waitingActive, waitingStale, plannedFresh, plannedStale, plannedOlder]

    const day5 = botActiveWorkSection(all, [], { now, staleDays: 5 })
    expect(day5.text).toContain('#1 in progress: "Fix auth" (stale 5d)')
    expect(day5.text).toContain('#2 waiting: "Await CI"')
    expect(day5.text).not.toContain('"Await CI" (stale')
    expect(day5.text).toContain('#3 waiting on "Vendor reply": "Await vendor" (stale 8d)')
    expect(day5.text).toContain('#5 planned: "Oldest backlog" (stale 20d)')
    expect(day5.text).toContain('#6 planned: "Older backlog" (stale 16d)')
    expect(day5.text.indexOf('#5 planned')).toBeLessThan(day5.text.indexOf('#6 planned'))
    expect(day5.text.indexOf('#3 waiting')).toBeLessThan(day5.text.indexOf('#5 planned'))
    expect(day5.text).not.toContain('Fresh backlog')
    expect(day5.text).toContain('(1 more:')

    // Fresh Planned backlog alone keeps NOTHING_LIVE_KEY; a worker linked to it stays visible.
    expect(botActiveWorkSection([plannedFresh], [], { now, staleDays: 5 }).key).toBe(
      NOTHING_LIVE_KEY
    )
    const withLinkedWorker = botActiveWorkSection(
      [plannedFresh],
      [runningWorker('ctx_planned_worker')],
      { now, staleDays: 5 }
    )
    expect(withLinkedWorker.text).toContain('dispatch:ctx_planned_worker working: "Run checks"')
    expect(withLinkedWorker.text).toContain('(1 more:')

    // Renaming a quiet Planned item or aging another stale day does not churn the key.
    const renamedFresh = botActiveWorkSection(
      all.map((item) => (item.number === 4 ? { ...item, title: 'Renamed backlog' } : item)),
      [],
      { now, staleDays: 5 }
    )
    expect(renamedFresh.key).toBe(day5.key)
    const day6 = botActiveWorkSection(all, [], { now: now + DAY, staleDays: 5 })
    expect(day6.text).toContain('#1 in progress: "Fix auth" (stale 6d)')
    expect(day6.key).toBe(day5.key)

    // Crossing from non-stale to stale DOES change the key.
    const beforeStale = botActiveWorkSection([working], [], { now: now - DAY, staleDays: 5 })
    const turnsStale = botActiveWorkSection([working], [], { now, staleDays: 5 })
    expect(turnsStale.key).not.toBe(beforeStale.key)

    // Look around facts include stale Working, Waiting, and Planned with their statuses.
    const facts = lookAroundIdleItemFacts(day5.idleLookItems ?? [])
    expect(facts).toContain('Item 1 "Fix auth" is In progress with nothing running (stale 5d).')
    expect(facts).toContain('Item 3 "Await vendor" is Waiting (stale 8d).')
    expect(facts).toContain('Item 5 "Oldest backlog" is Planned (stale 20d).')
    expect(facts).not.toContain('Await CI')
    expect(facts).not.toContain('Fresh backlog')
  })

  it('skips snoozed/fresh Planned items before views(), avoids extra recounts, and respects itemsStale', async () => {
    const store = openStore()
    const now = Date.now()
    // 12 older Planned items (6 snoozed until tomorrow, 6 whose snooze expired yesterday) must not starve item #13.
    for (let i = 0; i < 12; i += 1) {
      const { uid } = store.add(
        {
          ownerBotId: BOT.botId,
          chatId: BOT.chatId,
          source: { kind: 'home', title: null },
          title: `Snoozed planned ${i}`,
          status: 'planned',
          links: []
        },
        BOT,
        now - (50 - i) * DAY
      )
      const item = store.get(uid)!
      store.ownerSnooze(
        {
          items: [{ uid, othersLastEventId: item.lastEventId }],
          until: i < 6 ? now + DAY : now - DAY
        },
        OWNER,
        now - 40 * DAY
      )
    }
    store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: null },
        title: 'Ancient planned task',
        status: 'planned',
        links: []
      },
      BOT,
      now - 20 * DAY
    )
    for (let i = 0; i < 14; i += 1) {
      store.add(
        {
          ownerBotId: BOT.botId,
          chatId: BOT.chatId,
          source: { kind: 'home', title: null },
          title: `Recent planned ${i}`,
          status: 'planned',
          links: []
        },
        BOT,
        now - i * 60_000
      )
    }

    const viewed: number[] = []
    const queries: Parameters<BotItemsStore['list']>[0][] = []
    const makeRuntime = (itemsStale: 5 | 'never') =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readBotActiveWork reads only these members
      ({
        bots: { list: () => [{ id: BOT.botId, itemsStale }] },
        botItems: {
          store: () => ({
            list: async (query: Parameters<BotItemsStore['list']>[0]) => {
              queries.push(query)
              return store.list(query)
            }
          }),
          views: async (records: BotItemRecord[]) => {
            viewed.push(...records.map((record) => record.number))
            return records.map((record) => ({
              ...record,
              links: [],
              wait: null,
              chat: { id: record.chatId, kind: 'home' as const, title: 'Home Chat' }
            }))
          }
        },
        botWork: { listActive: async () => [] }
      }) as never

    const scope = { items: { kind: 'everyone' as const }, workers: false }
    const withStale = await readBotActiveWork(makeRuntime(5), BOT.botId, scope)
    expect(withStale.text).toContain('#13 planned: "Ancient planned task" (stale 20d)')
    expect(withStale.text).toContain('(26 more:')
    // Only the 1 eligible stale Planned item is hydrated via views(); the planned read skips recount.
    expect(viewed).toEqual([13])
    expect(queries.find((q) => q.statuses[0] === 'planned')).toMatchObject({
      order: 'asc',
      skipCounts: true
    })

    // With itemsStale: 'never', Planned is never queried or hydrated, and NOTHING_LIVE_KEY holds.
    viewed.length = 0
    queries.length = 0
    const withNever = await readBotActiveWork(makeRuntime('never'), BOT.botId, scope)
    expect(withNever.key).toBe(NOTHING_LIVE_KEY)
    expect(viewed).toEqual([])
    expect(queries.some((q) => q.statuses[0] === 'planned')).toBe(false)
  })
})
