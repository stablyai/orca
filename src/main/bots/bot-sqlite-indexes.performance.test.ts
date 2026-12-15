// #52423: partial indexes on bot-work.sqlite and bot-items.sqlite so BotWorkStore.liveRows and
// cross-bot BotItemsStore reads never fall back to full-table scans over closed history.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import type { BotItemBotActor } from './bot-items-input'
import { readBotActiveWork } from './bot-active-work-read'
import { BOT_ITEMS_MIGRATIONS, type BotItemRecord, migrateBotItems } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'
import { BOT_ITEM_USAGE_LIMIT_WAIT } from './bot-items-writes'
import { BotWorkStore } from './bot-work-store'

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

  it('uses covering partial status indexes on items for cross-bot queries', () => {
    const path = tempDbPath('bot-items.sqlite')
    const store = BotItemsStore.open(path)
    disposables.push(store)

    const working = store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: null },
        title: 'Working item',
        status: 'working',
        links: [{ kind: 'dispatch', ref: 'ctx_1' }]
      },
      BOT
    )
    const needsYou = store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: null },
        title: 'Needs you item',
        status: 'working',
        links: []
      },
      BOT
    )
    store.set(needsYou.uid, { status: 'needs_you', comment: 'Confirm?' }, BOT)
    const waiting = store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: null },
        title: 'Waiting item',
        status: 'working',
        links: []
      },
      BOT
    )
    store.usageLimitWait(waiting.uid, 'Resets soon')

    const prepare = vi.spyOn(SyncDatabase.prototype, 'prepare')
    const now = 1_800_000_000_000
    expect(store.needsYou([BOT.botId], now).counts).toEqual({ [BOT.botId]: 1 })
    const queries = prepare.mock.calls.map(([sql]) => sql)
    const visibleSql = queries.find((sql) => sql.includes('MAX(others_last_event_id)'))!
    const wakeSql = queries.find((sql) => sql.includes('MIN(snoozed_until)'))!
    const teammate = { actsForAccounts: ['acct-mate'] }
    prepare.mockClear()
    expect(store.needsYou([BOT.botId], now, { [BOT.botId]: 5 }, teammate).counts).toEqual({})
    const teammateLegacySql = prepare.mock.calls.find(([sql]) =>
      sql.includes('MIN(activity_at)')
    )![0]
    prepare.mockRestore()
    expect(store.workingDispatchItemUids()).toEqual([working.uid])
    expect(store.usageLimitWaitUids()).toEqual([waiting.uid])

    const db = new SyncDatabase(path)
    disposables.push({ dispose: () => db.close() })

    const needsYouPlan = explainPlan(db, visibleSql, BOT.botId, now)
    expect(
      needsYouPlan.some((line) =>
        line.includes('USING COVERING INDEX idx_items_needs_you_covering')
      )
    ).toBe(true)
    expect(needsYouPlan.some((line) => /^SCAN items$/.test(line))).toBe(false)
    const wakePlan = explainPlan(db, wakeSql, BOT.botId, now)
    expect(
      wakePlan.some((line) => line.includes('USING COVERING INDEX idx_items_needs_you_snoozed'))
    ).toBe(true)
    const cutoff = now - 5 * 86_400_000
    const accountArgs = JSON.stringify(teammate.actsForAccounts)
    const teammatePlan = explainPlan(
      db,
      teammateLegacySql,
      BOT.botId,
      cutoff,
      now,
      accountArgs,
      BOT.botId,
      cutoff,
      now,
      cutoff,
      accountArgs
    ).filter((line) => /\b(SCAN|SEARCH) items\b/.test(line))
    expect(teammatePlan).toHaveLength(2)
    expect(
      teammatePlan.every((line) => line.includes('USING COVERING INDEX idx_items_needs_you_'))
    ).toBe(true)

    const workingPlan = explainPlan(
      db,
      `SELECT items.uid FROM items
       WHERE items.status = 'working'
         AND EXISTS (
           SELECT 1 FROM item_links
           WHERE item_links.item_uid = items.uid AND item_links.kind = 'dispatch'
         )`
    )
    expect(
      workingPlan.some((line) => line.includes('USING COVERING INDEX idx_items_working'))
    ).toBe(true)
    expect(workingPlan.some((line) => /^SCAN items$/.test(line))).toBe(false)

    const waitingPlan = explainPlan(
      db,
      `SELECT items.uid FROM items JOIN item_events ON item_events.id = items.wait_event
       WHERE items.status = 'waiting' AND json_extract(item_events.actor, '$.kind') = 'orca'
         AND json_extract(item_events.actor, '$.why') = ?`,
      BOT_ITEM_USAGE_LIMIT_WAIT
    )
    expect(
      waitingPlan.some((line) => line.includes('USING COVERING INDEX idx_items_waiting'))
    ).toBe(true)
    expect(waitingPlan.some((line) => /^SCAN items$/.test(line))).toBe(false)

    db.exec(`CREATE TRIGGER fail_status_test BEFORE INSERT ON item_events
      WHEN NEW.kind = 'status' BEGIN SELECT RAISE(ABORT, 'status write failed'); END;`)
    expect(store.needsYou([BOT.botId], now).counts).toEqual({ [BOT.botId]: 1 })
    expect(() => store.set(needsYou.uid, { status: 'working' }, BOT, now)).toThrow(
      'status write failed'
    )
    expect(store.needsYou([BOT.botId], now).counts).toEqual({ [BOT.botId]: 1 })

    db.prepare('UPDATE items SET snoozed_until = ? WHERE uid = ?').run(now + 1000, needsYou.uid)
    expect(store.needsYou([BOT.botId], now)).toEqual({
      counts: {},
      othersLast: {},
      at: now,
      staleInMs: 1000
    })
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

  it('adds the covering status indexes to a shipped bot-items file without changing its version', () => {
    const db = new SyncDatabase(':memory:')
    for (const [step, { sql }] of BOT_ITEMS_MIGRATIONS.entries()) {
      db.exec(sql)
      db.exec(`PRAGMA user_version = ${step + 1}`)
    }
    db.exec(`INSERT INTO items (uid, number, owner_bot_id, chat_id, source, title, status, version,
        last_event_id, last_activity_at, created_at, updated_at, others_last_event_id)
      VALUES ('u_wait', 1, 'bot-1', 'home', '{"kind":"home"}', 'Wait', 'waiting', 1, 1, 100, 50, 100, 1)`)

    expect(migrateBotItems(db)).toBe('current')
    // Later migrations still run; the covering indexes themselves take no version.
    expect(Number(db.pragma('user_version', { simple: true }))).toBe(BOT_ITEMS_MIGRATIONS.length)

    const store = new BotItemsStore(db, false)
    disposables.push(store)
    expect(store.get('u_wait')?.status).toBe('waiting')
    expect(
      explainPlan(
        db,
        `SELECT owner_bot_id, last_activity_at, snoozed_until, others_last_event_id FROM items
           WHERE status = 'needs_you' AND items.acts_for_accounts IS NULL`
      ).some((line) => line.includes('USING COVERING INDEX idx_items_needs_you_covering'))
    ).toBe(true)
  })

  it('rebuilds v7 Needs you indexes on upgrade so scoped queries use covering indexes', () => {
    const db = new SyncDatabase(':memory:')
    disposables.push({ dispose: () => db.close() })
    // Simulate a DB stamped v7 by #57091: acts_for_accounts exists, but the two Needs you indexes
    // were created without it.
    for (const [step, { sql }] of BOT_ITEMS_MIGRATIONS.slice(0, 7).entries()) {
      db.exec(sql)
      db.exec(`PRAGMA user_version = ${step + 1}`)
    }
    db.exec('ALTER TABLE items ADD COLUMN acts_for_accounts TEXT')
    db.exec(`
      CREATE INDEX idx_items_needs_you_covering
        ON items(owner_bot_id, last_activity_at, snoozed_until, others_last_event_id)
        WHERE status = 'needs_you';
      CREATE INDEX idx_items_needs_you_snoozed
        ON items(owner_bot_id, snoozed_until, last_activity_at, others_last_event_id)
        WHERE status = 'needs_you' AND snoozed_until IS NOT NULL;
    `)

    expect(migrateBotItems(db)).toBe('current')
    expect(Number(db.pragma('user_version', { simple: true }))).toBe(BOT_ITEMS_MIGRATIONS.length)
    const floor = db.prepare("SELECT value FROM schema_meta WHERE key = 'write_floor'").get()?.value
    expect(floor).toBe(BOT_ITEMS_MIGRATIONS.length)

    const plan = explainPlan(
      db,
      `SELECT owner_bot_id, last_activity_at, snoozed_until, others_last_event_id FROM items
         WHERE status = 'needs_you' AND owner_bot_id = ? AND last_activity_at > ? AND items.acts_for_accounts IS NULL
       UNION ALL
       SELECT owner_bot_id, last_activity_at, snoozed_until, others_last_event_id FROM items
         WHERE status = 'needs_you' AND owner_bot_id = ? AND snoozed_until IS NOT NULL
           AND snoozed_until > ? AND last_activity_at <= ? AND items.acts_for_accounts IS NULL`,
      BOT.botId,
      0,
      BOT.botId,
      0,
      0
    )
    expect(
      plan.some((line) => line.includes('USING COVERING INDEX idx_items_needs_you_covering'))
    ).toBe(true)
    expect(
      plan.some((line) => line.includes('USING COVERING INDEX idx_items_needs_you_snoozed'))
    ).toBe(true)
  })

  it('seeks stale Planned items via partial planned-activity indexes without temp B-tree sorting', () => {
    const path = tempDbPath('bot-items-planned.sqlite')
    const store = BotItemsStore.open(path)
    disposables.push(store)

    const prepare = vi.spyOn(SyncDatabase.prototype, 'prepare')
    store.list({
      botId: BOT.botId,
      statuses: ['planned'],
      order: 'asc',
      activeAtMost: 1_000,
      skipCounts: true,
      limit: 12
    })
    const everyoneSql = String(prepare.mock.calls.at(-1)?.[0])
    store.list({
      botId: BOT.botId,
      statuses: ['planned'],
      actsForAccounts: null,
      order: 'asc',
      activeAtMost: 1_000,
      skipCounts: true,
      limit: 12
    })
    const ownerSql = String(prepare.mock.calls.at(-1)?.[0])
    const beforeCursor = prepare.mock.calls.length
    store.list({
      botId: BOT.botId,
      statuses: ['planned'],
      order: 'asc',
      activeAtMost: 1_000,
      cursor: { at: 500, number: 12 },
      skipCounts: true,
      limit: 12
    })
    const cursorSqls = prepare.mock.calls.slice(beforeCursor).map(([sql]) => String(sql))
    prepare.mockRestore()

    const db = new SyncDatabase(path)
    disposables.push({ dispose: () => db.close() })
    const everyonePlan = explainPlan(db, everyoneSql, BOT.botId, 1_000, 12)
    expect(
      everyonePlan.some((line) => line.includes('USING INDEX idx_items_planned_activity'))
    ).toBe(true)
    expect(everyonePlan.some((line) => line.includes('TEMP B-TREE'))).toBe(false)

    const ownerPlan = explainPlan(db, ownerSql, BOT.botId, 1_000, 12)
    expect(
      ownerPlan.some((line) => line.includes('USING INDEX idx_items_planned_owner_activity'))
    ).toBe(true)
    expect(ownerPlan.some((line) => line.includes('TEMP B-TREE'))).toBe(false)

    expect(cursorSqls).toHaveLength(2)
    const sameAtPlan = explainPlan(db, cursorSqls[0]!, BOT.botId, 500, 12, 12)
    expect(
      sameAtPlan.some(
        (line) =>
          line.includes('USING INDEX idx_items_planned_activity') &&
          line.includes('<expr>=?') &&
          line.includes('number>?')
      )
    ).toBe(true)
    expect(sameAtPlan.some((line) => line.includes('TEMP B-TREE'))).toBe(false)

    const afterAtPlan = explainPlan(db, cursorSqls[1]!, BOT.botId, 500, 1_000, 12)
    expect(
      afterAtPlan.some(
        (line) =>
          line.includes('USING INDEX idx_items_planned_activity') &&
          line.includes('<expr>>?') &&
          line.includes('<expr><?')
      )
    ).toBe(true)
    expect(afterAtPlan.some((line) => line.includes('TEMP B-TREE'))).toBe(false)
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

  it('#59909: heals and advances item_waiting_asks across repeated dispatch links without repeating full-history scans', () => {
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
    for (let i = 0; i < 100; i += 1) {
      store.comment(uid, `Update ${i}`, BOT)
    }

    const prepare = vi.spyOn(SyncDatabase.prototype, 'prepare')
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

  it('#59909: bounds per-refresh Planned hydration and advances cursor past exempt open-PR prefixes', async () => {
    const store = BotItemsStore.open(':memory:')
    disposables.push(store)
    const day = 24 * 60 * 60_000
    const now = 1_800_000_000_000
    vi.useFakeTimers()
    vi.setSystemTime(now)

    const exemptUids = new Set<string>()
    for (let i = 0; i < 60; i += 1) {
      const { uid } = store.add(
        {
          ownerBotId: BOT.botId,
          chatId: BOT.chatId,
          source: { kind: 'home', title: null },
          title: `Exempt planned ${i}`,
          status: 'planned',
          links: [{ kind: 'pr', ref: `acme/app#${i + 1}` }]
        },
        BOT,
        now - (90 - i) * day
      )
      exemptUids.add(uid)
    }
    store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: null },
        title: 'Stale planned #61',
        status: 'planned',
        links: []
      },
      BOT,
      now - 10 * day
    )

    let viewedCount = 0
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readBotActiveWork reads only these members
    const runtime = {
      bots: { list: () => [{ id: BOT.botId, itemsStale: 5 }] },
      botItems: {
        store: () => ({
          list: async (query: Parameters<BotItemsStore['list']>[0]) => store.list(query)
        }),
        views: async (records: BotItemRecord[]) => {
          viewedCount += records.length
          return records.map((record) => ({
            ...record,
            links: exemptUids.has(record.uid)
              ? [
                  {
                    kind: 'pr' as const,
                    ref: `acme/app#${record.number}`,
                    pr: {
                      shown: true as const,
                      ref: `acme/app#${record.number}`,
                      number: record.number,
                      url: `https://github.com/acme/app/pull/${record.number}`,
                      state: 'open' as const,
                      checks: null,
                      review: null,
                      checkedAt: now
                    }
                  }
                ]
              : [],
            wait: null,
            chat: { id: record.chatId, kind: 'home' as const, title: 'Home Chat' }
          }))
        }
      },
      botWork: { listActive: async () => [] }
    } as never

    const scope = { items: { kind: 'everyone' as const }, workers: false }
    const first = await readBotActiveWork(runtime, BOT.botId, scope)
    expect(viewedCount).toBe(48)
    expect(first.text).not.toContain('Stale planned #61')

    viewedCount = 0
    vi.setSystemTime(now + 20_000)
    const second = await readBotActiveWork(runtime, BOT.botId, scope)
    expect(viewedCount).toBe(13)
    expect(second.text).toContain('#61 planned: "Stale planned #61" (stale 10d)')
    expect(second.text).toContain('(60 more:')
  })
})
