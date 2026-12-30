// #52423: partial indexes on bot-work.sqlite and bot-items.sqlite so BotWorkStore.liveRows and
// cross-bot BotItemsStore reads never fall back to full-table scans over closed history.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import type { BotItemBotActor } from './bot-items-input'
import { readBotActiveWork } from '../work/bot-active-work-read'
import type { BotItemRecord } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'
import { BotWorkStore } from '../work/bot-work-store'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot-1', chatId: 'home' }

function explainPlan(db: SyncDatabase, sql: string, ...params: (string | number)[]): string[] {
  return db
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all(...params)
    .map((row) => String(row.detail ?? ''))
}

describe('bot SQLite partial/covering index query plans', () => {
  const dirs: string[] = []
  const disposables: { dispose: () => void }[] = []

  const tempDbPath = (name: string): string => {
    const dir = mkdtempSync(join(tmpdir(), 'bot-sqlite-indexes-'))
    dirs.push(dir)
    return join(dir, name)
  }

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    for (const item of disposables.splice(0)) {
      item.dispose()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('uses partial live-rows index idx_bot_work_live_bot for BotWorkStore.liveRows queries', () => {
    const path = tempDbPath('bot-work.sqlite')
    const store = BotWorkStore.open(path)
    disposables.push(store)
    store.bind({
      botId: 'bot-1',
      address: { source: 'slack', externalId: 'T1:C1:1.0' },
      taskId: 'task-1',
      dispatchId: 'dispatch-1',
      host: 'local'
    })
    // Explain the SQL liveRows actually runs, so a change to its query is caught here.
    const prepare = vi.spyOn(SyncDatabase.prototype, 'prepare')
    expect(store.liveRows('bot-1')).toHaveLength(1)
    const perBotSql = String(prepare.mock.calls.at(-1)?.[0])
    expect(store.liveRows()).toHaveLength(1)
    const allBotsSql = String(prepare.mock.calls.at(-1)?.[0])
    prepare.mockRestore()

    const db = new SyncDatabase(path)
    disposables.push({ dispose: () => db.close() })

    const perBotPlan = explainPlan(db, perBotSql, 'bot-1')
    expect(
      perBotPlan.some((line) => line.includes('SEARCH bot_work USING INDEX idx_bot_work_live_bot'))
    ).toBe(true)
    expect(perBotPlan.some((line) => /^SCAN bot_work$/.test(line))).toBe(false)

    const allBotsPlan = explainPlan(db, allBotsSql)
    expect(
      allBotsPlan.some((line) => line.includes('SCAN bot_work USING INDEX idx_bot_work_live_bot'))
    ).toBe(true)
    expect(allBotsPlan.some((line) => /^SCAN bot_work$/.test(line))).toBe(false)
  })

  // #57100: item changes must leave other owners' counts cached.
  it.each([20, 200])('recounts only the changed owner among %i bots', (botCount) => {
    const store = BotItemsStore.open(':memory:')
    disposables.push(store)
    const at = 1_800_000_000_000
    const actors = Array.from({ length: botCount }, (_, i) => ({ ...BOT, botId: `bot-${i}` }))
    const rows = actors.map((actor) => {
      const { uid } = store.add(
        {
          ownerBotId: actor.botId,
          chatId: actor.chatId,
          source: { kind: 'home', title: null },
          title: 'Old unanswered question',
          status: 'working',
          links: []
        },
        actor,
        at - 8 * 86_400_000
      )
      store.set(
        uid,
        { status: 'needs_you', comment: 'What should we do?' },
        actor,
        at - 7 * 86_400_000
      )
      return uid
    })
    const ids = actors.map(({ botId }) => botId)
    expect(Object.keys(store.needsYou(ids, at).counts)).toHaveLength(botCount)

    const prepare = vi.spyOn(SyncDatabase.prototype, 'prepare')
    store.set(rows[0], { status: 'working' }, actors[0], at + 1)
    const { counts } = store.needsYou(ids, at + 1)
    expect(counts[actors[0].botId]).toBeUndefined()
    expect(Object.keys(counts)).toHaveLength(botCount - 1)
    expect(
      prepare.mock.calls.filter(([sql]) => sql.includes('MAX(others_last_event_id)'))
    ).toHaveLength(1)
    prepare.mockClear()
    store.comment(rows[0], 'Working on it.', actors[0], [], at + 2)
    expect(store.needsYou(ids, at + 2).counts).toEqual(counts)
    expect(
      prepare.mock.calls.filter(([sql]) => sql.includes('MAX(others_last_event_id)'))
    ).toHaveLength(0)
  })

  it('#59325: skips view hydration and extra recounts for quiet Planned backlog', async () => {
    const store = BotItemsStore.open(':memory:')
    disposables.push(store)
    const day = 24 * 60 * 60_000
    const now = 1_800_000_000_000
    vi.useFakeTimers()
    vi.setSystemTime(now)

    store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: null },
        title: 'Stale planned',
        status: 'planned',
        links: []
      },
      BOT,
      now - 20 * day
    )
    for (let i = 0; i < 12; i += 1) {
      store.add(
        {
          ownerBotId: BOT.botId,
          chatId: BOT.chatId,
          source: { kind: 'home', title: null },
          title: `Fresh planned ${i}`,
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
        parts: {
          bots: {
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
            botWork: { listActive: async () => [] },
            records: { list: () => [{ id: BOT.botId, itemsStale }] }
          }
        }
      }) as never

    const scope = { items: { kind: 'everyone' as const }, workers: false }
    await readBotActiveWork(makeRuntime(5), BOT.botId, scope)
    expect(viewed).toEqual([1])
    expect(queries.find((q) => q.statuses[0] === 'planned')).toMatchObject({
      order: 'asc',
      skipCounts: true
    })

    viewed.length = 0
    queries.length = 0
    await readBotActiveWork(makeRuntime('never'), BOT.botId, scope)
    expect(viewed).toEqual([])
    expect(queries.some((q) => q.statuses[0] === 'planned')).toBe(false)
  })

  it('#59909: heals and advances item_waiting_asks across repeated comments and dispatch links without repeating full-history scans', () => {
    const store = BotItemsStore.open(':memory:')
    disposables.push(store)
    const { uid } = store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: null },
        title: 'Long history ask',
        status: 'working',
        links: []
      },
      BOT
    )
    store.set(
      uid,
      {
        status: 'needs_you',
        ask: { questions: [{ prompt: 'Ship?', options: [{ label: 'Yes' }] }] }
      },
      BOT
    )
    const prepare = vi.spyOn(SyncDatabase.prototype, 'prepare')
    for (let i = 0; i < 100; i += 1) {
      store.comment(uid, `Update ${i}`, BOT)
    }

    for (let i = 0; i < 70; i += 1) {
      store.link(uid, [{ kind: 'dispatch', ref: `ctx_link_${i}` }], BOT)
    }
    const fullHistoryScans = prepare.mock.calls.filter(
      ([sql]) => String(sql).trim() === 'SELECT * FROM item_events WHERE item_uid = ? ORDER BY id'
    ).length
    prepare.mockRestore()

    expect(fullHistoryScans).toBe(1)
    expect(store.get(uid)?.status).toBe('needs_you')
  })
})
