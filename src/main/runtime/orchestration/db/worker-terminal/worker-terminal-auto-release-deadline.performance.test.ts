// Guards #54423: failure settlement rearms auto-release, whose next-deadline read must use its deadline index.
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
  db = new OrchestrationDb(':memory:')
  db.db.exec(
    `WITH RECURSIVE r(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM r WHERE i <= ${unrelated})
     INSERT INTO worker_terminal_resources (id, origin_dispatch_id, owner_dispatch_id, terminal_handle)
     SELECT 'res_' || i, 'ctx_' || i, 'ctx_' || i, 'term_' || i FROM r`
  )
  return db.db
    .prepare(`EXPLAIN QUERY PLAN ${NEXT_WORKER_TERMINAL_AUTO_RELEASE_SQL}`)
    .all()
    .map((r) => String(r.detail ?? ''))
}

it('reads the next release deadline through its index at 100 and 1000 unrelated terminals', () => {
  const small = plan(100)
  expect(small).toContain(
    'SEARCH worker_terminal_resources USING INDEX idx_worker_terminal_resources_auto_release (auto_release_at>?)'
  )
  expect(small).toContain(
    'SEARCH worker_terminal_resources USING INDEX idx_worker_terminal_resources_auto_release_suspended'
  )
  expect(plan(1_000)).toEqual(small)
})
