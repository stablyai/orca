// #103147: with statistics from a near-empty database, SQLite scanned every Dispatch and walked the
// follow-ups again for each, blocking the server for up to two minutes.
import { expect, it, onTestFinished, vi } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import { crewRecipientOwnerQueries } from './crew-recipient-owner-queries'

it('walks out from the follow-ups it found, even with statistics from a near-empty database', () => {
  const db = new OrchestrationDb(':memory:')
  onTestFinished(() => db.close())
  const run = db.runs.createRun({
    objective: 'o',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  db.db.exec(`
    INSERT INTO tasks (id, run_id, spec, status) VALUES ('t', '${run.id}', 's', 'completed');
    INSERT INTO dispatch_contexts (id, run_id, task_id, status) VALUES ('d', '${run.id}', 't', 'completed');
    INSERT INTO worker_dispatches (dispatch_id, state) VALUES ('d', 'succeeded');
    INSERT INTO worker_terminal_resources (id, origin_dispatch_id, owner_dispatch_id, terminal_handle, updated_at)
      VALUES ('r', 'd', 'd', 'h', '2026-01-01T00:00:00Z');
    ANALYZE;`)

  const prepare = vi.spyOn(db.db, 'prepare')
  expect(
    crewRecipientOwnerQueries(db)
      .followUps(['d'])
      .map(({ id }) => id)
  ).toEqual(['d'])
  const loops = db.db
    .prepare(`EXPLAIN QUERY PLAN ${prepare.mock.lastCall?.[0]}`)
    .all('[]')
    .flatMap((row) => /^(?:SCAN|SEARCH) ([ndpr])\b/.exec(String(row.detail))?.[1] ?? [])
  // Outer loop first: n = found follow-ups, d = Dispatches, p = prior owners, r = terminal resources.
  expect(loops.join('')).toBe('ndndnrprnrprndpr')
})
