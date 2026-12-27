import { expect, it, vi } from 'vitest'
import { BotItemsStore } from '../../../../../bots/items/bot-items-store'
import { migrateBotItems } from '../../../../../bots/items/bot-items-schema'
import SyncDatabase from '../../../../../sqlite/sync-database'
import type { SqliteStatement } from '../../../../../sqlite/sqlite-statement'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { assertNoWaitingAsk } from './bot-status-waiting-ask'

const ASKER = '11111111-1111-4111-8111-111111111111'
const ASKED = '22222222-2222-4222-8222-222222222222'
const CREATED_AT = '2026-11-30 07:00:00'

// #52986: Runs the asked chat no longer coordinates add no seeks; each it still coordinates adds one.
it.each([
  [100, 101],
  [1000, 1001]
])(
  'bounds the direct lookup with %i retained Runs and closed-item asks',
  async (n, continuations) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-30T08:00:00Z'))
    const db = new OrchestrationDb(':memory:')
    const itemDb = new SyncDatabase(':memory:')
    migrateBotItems(itemDb)
    const items = new BotItemsStore(itemDb, false)
    try {
      const run = db.db.prepare('INSERT INTO runs (id, objective) VALUES (?, ?)')
      const remember = db.db.prepare(
        'INSERT INTO run_coordinator_handles (run_id, terminal_handle) VALUES (?, ?)'
      )
      const message = db.db.prepare(
        `INSERT INTO messages (id, run_id, from_handle, to_handle, subject, type, created_at)
       VALUES (?, ?, ?, ?, 'Question', 'question', ?)`
      )
      const request = db.db.prepare(
        `INSERT INTO bot_requests (message_id, root_key, from_bot_id, to_bot_id, purpose, depth, record, created_at)
       VALUES (?, ?, 'ranger', 'ranger', 'question', 0, ?, ?)`
      )
      const from = `orca_session_id:${ASKER}`
      const to = `orca_session_id:${ASKED}`
      const addAsk = (id: string, runId: string, address: string, record = '{}') => {
        message.run(id, runId, from, address, CREATED_AT)
        request.run(id, id, record, CREATED_AT)
      }
      run.run('run_direct', 'Direct messages')
      addAsk('msg_older', 'run_direct', to)
      for (let i = 0; i < n; i += 1) {
        const id = `run_old_${i}`
        run.run(id, 'Retained Run')
        remember.run(id, to)
        addAsk(`msg_run_${i}`, id, `run:${id}`)
        addAsk(`msg_direct_${i}`, 'run_direct', to, '{"item":"closed-item"}')
      }
      addAsk('msg_newest', 'run_direct', to)

      const prepare = db.db.prepare.bind(db.db)
      const prepareItem = itemDb.prepare.bind(itemDb)
      let coordinated = 0
      const check = async (id: string, seeks: number, itemReads: number) => {
        const getStatus = vi.fn(async (uid: string) => items.getStatus(uid))
        const itemStatements = new Set<SqliteStatement>()
        vi.spyOn(itemDb, 'prepare').mockImplementation((sql) => {
          const statement = prepareItem(sql)
          itemStatements.add(statement)
          return statement
        })
        const statements = vi.spyOn(db.db, 'prepare').mockImplementation((sql) => {
          const statement = prepare(sql)
          vi.spyOn(statement, 'get')
          vi.spyOn(statement, 'all')
          return statement
        })
        try {
          await expect(
            assertNoWaitingAsk(
              db,
              { getStatus },
              { id: 'ranger', name: 'Ranger', sessionId: ASKER },
              'ranger',
              ASKED,
              null
            )
          ).rejects.toThrow(`reply --id ${id}`)
          expect(getStatus).toHaveBeenCalledTimes(itemReads)
          expect(itemStatements.size).toBe(itemReads === 0 ? 0 : 1)
          // The fourth is the refused question's one outcome lookup, whatever is retained.
          expect(statements.mock.calls).toHaveLength(4)
          const [runs, asks, requests, outcome] = statements.mock.results.map(({ value }) => value)
          expect(runs.all).toHaveBeenCalledTimes(1)
          expect(outcome.get).toHaveBeenCalledTimes(1)
          for (const statement of [asks, requests]) {
            expect(statement.all).not.toHaveBeenCalled()
          }
          expect(asks.get).toHaveBeenCalledTimes(seeks + coordinated)
          expect(requests.get).toHaveBeenCalledTimes(seeks)
          return statements.mock.calls[1][0]
        } finally {
          vi.restoreAllMocks()
        }
      }
      const lookup = await check('msg_newest', 1, 0)
      prepare("DELETE FROM messages WHERE id = 'msg_newest'").run()
      await check('msg_older', continuations, 1)
      prepare(
        "UPDATE bot_requests SET record = json_object('item', message_id) WHERE message_id LIKE 'msg_direct_%'"
      ).run()
      await check('msg_older', continuations, n)

      prepare(
        `UPDATE runs SET coordinator_orca_session_id = ?,
           coordinator_orca_session_id_generation = consumer_generation
         WHERE id IN ('run_old_0', 'run_old_1')`
      ).run(ASKED)
      prepare("DELETE FROM messages WHERE id LIKE 'msg_run_%' OR id LIKE 'msg_direct_%'").run()
      coordinated = 2
      await check('msg_older', 1, 0)

      const plan = prepare(`EXPLAIN QUERY PLAN ${lookup}`)
        .all('ranger', from, to, CREATED_AT, '9999-12-31 23:59:59', Number.MAX_SAFE_INTEGER)
        .map((row) => String(row.detail))
      expect(plan).toContainEqual(
        expect.stringMatching(
          /SEARCH m USING INDEX idx_messages_chat_request_pair \(from_handle=\? AND to_handle=\? AND created_at>\?/
        )
      )
      expect(plan.some((step) => step.includes('TEMP B-TREE'))).toBe(false)
    } finally {
      vi.restoreAllMocks()
      vi.useRealTimers()
      db.close()
      items.dispose()
    }
  }
)
