// Guards #54423: a failed worker attempt now settles and rearms auto-release, whose next-deadline read walked
// every unreleased worker terminal, deadline or not. It must seek live deadlines however many others exist.
import { afterEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { NEXT_WORKER_TERMINAL_AUTO_RELEASE_SQL } from './worker-terminal-auto-release'

let db: OrchestrationDb | undefined
afterEach(() => {
  db?.close()
  db = undefined
})

function plan(unrelated: number): string[] {
  db?.close()
  const database = new OrchestrationDb(':memory:')
  db = database
  const insert = database.db.prepare(
    `INSERT INTO worker_terminal_resources (id, origin_dispatch_id, owner_dispatch_id, terminal_handle)
     VALUES (?, ?, ?, ?)`
  )
  for (let i = 0; i < unrelated; i += 1) {
    insert.run(`res_${i}`, `ctx_${i}`, `ctx_${i}`, `term_${i}`)
  }
  return database.db
    .prepare(`EXPLAIN QUERY PLAN ${NEXT_WORKER_TERMINAL_AUTO_RELEASE_SQL}`)
    .all()
    .map((row) => String(row.detail ?? ''))
}

it('reads the next release deadline through its index, at 100 and 1000 unrelated terminals alike', () => {
  const small = plan(100)
  // A range on the deadline skips every terminal without one.
  expect(small).toContain(
    'SEARCH worker_terminal_resources USING INDEX idx_worker_terminal_resources_release_deadline (release_state=? AND auto_release_at>?)'
  )
  expect(plan(1_000)).toEqual(small)
})
