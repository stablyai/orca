// Guards O(k) scale for `bots.items.owner.list({ needsYouOnly: true })` so
// Activity Center never scans all open/closed items, item_links, or linked workers.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BOT_ITEM_LIMITS } from '../../../../shared/bots/items/bot-items'
import type { Bot } from '../../../../shared/bot-types'
import { BotItemsHost } from '../../../bots/bot-items-runtime'
import type { BotItemsRemote } from '../../../bots/bot-items-ops'
import type { BotItemBotActor } from '../../../bots/bot-items-input'
import { BotItemsStore } from '../../../bots/bot-items-store'
import type { BotWorkRuntime } from '../../../bots/bot-work-runtime'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import SyncDatabase from '../../../sqlite/sync-database'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { orchestrationReader } from '../../orchestration/db/reader-worker/orchestration-reader-client'
import type { RpcContext } from '../core'
import { BOT_ITEMS_OWNER_METHODS } from './bots-items-owner-methods'

const BOT_ID = 'bot-perf'
const ACTOR: BotItemBotActor = { kind: 'bot', botId: BOT_ID, chatId: 'chat-home' }
const BOT: Bot = makeTestBot({ id: BOT_ID, name: 'Perf Bot' })
const NEEDS_YOU_COUNT = 5

const LIST_METHOD = BOT_ITEMS_OWNER_METHODS.find((entry) => entry.name === 'bots.items.owner.list')!

type ScaleResult = {
  returnedCount: number
  allNeedsYou: boolean
  allEmptyLinks: boolean
  allHaveQuestions: boolean
  counts: Record<string, number>
  listCalls: number
  countGroupByQueries: number
  itemLinksQueries: number
  itemsVisited: number
  orchestrationReaderCalls: number
  listQueryPlan: string[]
  listSql: string
}

describe('bots.items.owner.list needsYouOnly scale contract', () => {
  const dirs: string[] = []
  const cleanups: (() => void)[] = []

  afterEach(() => {
    vi.restoreAllMocks()
    for (const cleanup of cleanups.splice(0)) {
      cleanup()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  async function measureAtScale(totalItems: number): Promise<ScaleResult> {
    const dir = mkdtempSync(join(tmpdir(), 'bot-items-needs-you-perf-'))
    dirs.push(dir)
    const dbPath = join(dir, 'bot-items.sqlite')
    BotItemsStore.open(dbPath).dispose()

    const db = new SyncDatabase(dbPath)
    db.pragma('synchronous = OFF')
    const orchDb = new OrchestrationDb(':memory:')
    cleanups.push(() => orchDb.close())

    let tracking = false
    let itemsVisited = 0
    let countGroupByQueries = 0
    let itemLinksQueries = 0
    let listSql = ''
    db.function('track_item_visit', () => {
      if (tracking) {
        itemsVisited += 1
      }
      return 1
    })

    const rawPrepare = db.prepare.bind(db)
    db.prepare = (sql: string) => {
      if (tracking) {
        if (sql.includes('GROUP BY status')) {
          countGroupByQueries += 1
        }
        if (sql.includes('FROM item_links')) {
          itemLinksQueries += 1
        }
        if (sql.includes("status = 'needs_you'") && sql.includes('ORDER BY')) {
          listSql = sql
          const instrumented = sql.replace(
            "AND status = 'needs_you'",
            "AND status = 'needs_you' AND track_item_visit()"
          )
          return rawPrepare(instrumented)
        }
      }
      return rawPrepare(sql)
    }

    const store = new BotItemsStore(db, false, true)
    cleanups.push(() => store.dispose())

    const task = orchDb.createTask({ runId: 'run_legacy_local', spec: 'Worker task' })
    const { dispatch } = orchDb.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      startOptions: { agent: 'codex' }
    })

    // Seed N total items: 5 needs_you, rest split across open (working/planned/waiting) and closed (done/canceled),
    // every item carrying a real dispatch link to prove link/worker joins are completely bypassed.
    let at = 1_800_000_000_000
    for (let i = 0; i < totalItems; i += 1) {
      const isNeedsYou = i < NEEDS_YOU_COUNT
      const { uid } = store.add(
        {
          ownerBotId: BOT_ID,
          chatId: 'chat-home',
          source: { kind: 'home', title: 'Home Chat' },
          title: isNeedsYou ? `Needs you ${i}` : `Background item ${i}`,
          status: !isNeedsYou && i % 4 === 0 ? 'planned' : 'working',
          links: [{ kind: 'dispatch', ref: dispatch.id }]
        },
        ACTOR,
        (at += 10)
      )
      if (isNeedsYou) {
        store.set(uid, { status: 'needs_you', comment: `Confirm item ${i}?` }, ACTOR, (at += 10))
      } else if (i % 4 === 1) {
        store.set(uid, { status: 'waiting', note: 'Waiting on check' }, ACTOR, (at += 10))
      } else if (i % 4 === 2) {
        store.close(uid, 'done', 'Shipped', ACTOR, undefined, (at += 10))
      } else if (i % 4 === 3 && i % 8 === 3) {
        store.close(uid, 'canceled', 'Dropped', ACTOR, undefined, (at += 10))
      }
    }

    let listCalls = 0
    const remoteStore: Pick<BotItemsRemote, 'list' | 'viewRows'> = {
      list: async (query) => {
        listCalls += 1
        return store.list(query)
      },
      viewRows: async (...args) => store.viewRows(...args)
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: BotItemLinkJoin only reads getOrchestrationDb and fleet status snapshot.
    const workRuntime = {
      getOrchestrationDb: () => orchDb,
      getOrchestrationFleetAgentStatusSnapshot: () => []
    } as unknown as BotWorkRuntime

    const botItemsHost = new BotItemsHost({
      workRuntime,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: host.store() is overridden via spy below.
      db: { items: vi.fn(() => remoteStore), dispose: vi.fn() } as never,
      bots: () => [BOT],
      githubCache: () => ({ pr: {}, issue: {} }),
      automations: () => [],
      chatTitle: () => 'Home Chat',
      chatExists: () => true,
      chatRoot: (id) => id,
      threadChats: () => [],
      automationRunChat: () => false,
      notify: () => {},
      sendMail: async () => true
    })
    cleanups.push(() => botItemsHost.dispose())
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: LIST and views call only list() and viewRows().
    vi.spyOn(botItemsHost, 'store').mockReturnValue(remoteStore as BotItemsRemote)

    const readerSpy = vi.spyOn(orchestrationReader(), 'read')

    const context = {
      runtime: {
        bots: { assertEnabled: () => {}, list: () => [BOT] },
        botItems: botItemsHost
      }
    }
    const params = LIST_METHOD.params.parse({
      botId: BOT_ID,
      needsYouOnly: true,
      summary: true
    })

    tracking = true
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only runtime.bots and runtime.botItems.
    const result = await LIST_METHOD.handler(params, context as unknown as RpcContext)
    tracking = false

    const explainDb = new SyncDatabase(dbPath)
    cleanups.push(() => explainDb.close())
    const listQueryPlan = explainDb
      .prepare(`EXPLAIN QUERY PLAN ${listSql}`)
      .all(BOT_ID, BOT_ITEM_LIMITS.listPageMax + 1)
      .map((row) => String(row.detail ?? ''))

    return {
      returnedCount: result.items.length,
      allNeedsYou: result.items.every((item) => item.status === 'needs_you'),
      allEmptyLinks: result.items.every((item) => item.links.length === 0),
      allHaveQuestions: result.items.every((item) => item.question !== null),
      counts: result.counts,
      listCalls,
      countGroupByQueries,
      itemLinksQueries,
      itemsVisited,
      orchestrationReaderCalls: readerSpy.mock.calls.length,
      listQueryPlan,
      listSql
    }
  }

  it('stays O(k) across N=100 and 10N=1000 items with 0 worker reads, 1 list call, and indexed plan', async () => {
    const at100 = await measureAtScale(100)
    const at1000 = await measureAtScale(1_000)

    for (const run of [at100, at1000]) {
      expect(run.returnedCount).toBe(NEEDS_YOU_COUNT)
      expect(run.allNeedsYou).toBe(true)
      expect(run.allEmptyLinks).toBe(true)
      expect(run.allHaveQuestions).toBe(true)
      expect(run.counts).toEqual({})
      expect(run.listCalls).toBe(1)
      expect(run.countGroupByQueries).toBe(0)
      expect(run.itemLinksQueries).toBe(0)
      expect(run.itemsVisited).toBe(NEEDS_YOU_COUNT)
      expect(run.orchestrationReaderCalls).toBe(0)
      expect(
        run.listQueryPlan.some(
          (line) =>
            line.includes('idx_items_needs_you') ||
            (line.includes('idx_items_owner_open') && line.includes('status=?'))
        )
      ).toBe(true)
      expect(run.listQueryPlan.some((line) => line.includes('json_each'))).toBe(false)
      expect(run.listQueryPlan.some((line) => /^SCAN items$/.test(line))).toBe(false)
    }

    // Constant O(k) SQLite work across 10x total-item growth.
    expect(at1000.itemsVisited).toBe(at100.itemsVisited)
    expect(at1000.listCalls).toBe(at100.listCalls)
  })
})
