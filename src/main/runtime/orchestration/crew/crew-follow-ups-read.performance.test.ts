// #103147: stale sqlite_stat1 from a near-empty DB made SQLite reorder followUps joins and scan
// dispatch_contexts / worker_terminal_resources instead of seeking by PK/unique index, blocking orcad.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import { crewRecipientOwnerQueries } from './crew-recipient-owner-queries'

let db: OrchestrationDb

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})

afterEach(() => {
  vi.restoreAllMocks()
  db.close()
})

it('seeks by index in followUps even with stale sqlite_stat1 from a near-empty DB', () => {
  const run = db.runs.createRun({
    objective: 'follow-ups',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const insTask = db.db.prepare(
    `INSERT INTO tasks (id, run_id, spec, status) VALUES (?, ?, 'spec', 'completed')`
  )
  const insDispatch = db.db.prepare(
    `INSERT INTO dispatch_contexts (id, run_id, task_id, status, follow_up_of_dispatch_id, assignee_handle)
     VALUES (?, ?, ?, 'completed', ?, ?)`
  )
  const insWorker = db.db.prepare(
    `INSERT INTO worker_dispatches (dispatch_id, state) VALUES (?, 'succeeded')`
  )
  const insResource = db.db.prepare(
    `INSERT INTO worker_terminal_resources (id, origin_dispatch_id, owner_dispatch_id, prior_owner_dispatch_ids, terminal_handle, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  )

  // Seed one row per table and analyze to reproduce stale stats from startup on an almost-empty DB.
  insTask.run('t0', run.id)
  insDispatch.run('d0', run.id, 't0', null, 'h0')
  insWorker.run('d0')
  insResource.run('r0', 'd0', 'd0', '[]', 'h0', '2026-01-01T00:00:00Z')
  db.db.exec('ANALYZE')

  const seeds: string[] = []
  for (let i = 1; i < 252; i++) {
    insTask.run(`t${i}`, run.id)
    const followUp = i % 5 === 0 ? `d${i - 1}` : null
    const handle = i % 11 === 0 ? null : `h${i}`
    insDispatch.run(`d${i}`, run.id, `t${i}`, followUp, handle)
    if (i % 7 !== 0) {
      insWorker.run(`d${i}`)
    }
    if (i < 169) {
      const prior = i % 3 === 0 ? JSON.stringify([`d${i - 1}`]) : '[]'
      insResource.run(
        `r${i}`,
        `d${i}`,
        `d${i}`,
        prior,
        `h${i}`,
        `2026-01-01T00:${String(i % 60).padStart(2, '0')}:00Z`
      )
    }
    if (i % 10 === 0) {
      seeds.push(`d${i}`)
    }
  }

  // Add a dispatch with no owned resource that is only referenced via prior_owner_dispatch_ids.
  insTask.run('t_prior', run.id)
  insDispatch.run('d_prior', run.id, 't_prior', null, 'h_prior')
  insResource.run(
    'r_prior',
    'd200',
    'd200',
    JSON.stringify(['d_prior']),
    'h200',
    '2026-01-02T00:00:00Z'
  )
  seeds.push('d_prior')

  const prepare = db.db.prepare.bind(db.db)
  let capturedSql = ''
  vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
    if (sql.includes('crew_follow_up_nodes')) {
      capturedSql = sql
    }
    return prepare(sql)
  })

  const queries = crewRecipientOwnerQueries(db)
  // Capture SQL before running the query so a regressed plan fails fast instead of hanging.
  expect(queries.followUps([])).toEqual([])
  expect(capturedSql).toContain('crew_follow_up_nodes')

  const plan = prepare(`EXPLAIN QUERY PLAN ${capturedSql}`)
    .all(JSON.stringify(seeds))
    .map((row) => String(row.detail))
  const scans = plan.filter((step) => /\bSCAN (?!json_each\b|n\b)/.test(step))
  expect(scans).toEqual([])
  expect(plan).toEqual(
    expect.arrayContaining([
      'SEARCH d USING INDEX sqlite_autoindex_dispatch_contexts_1 (id=?)',
      'SEARCH d USING INDEX idx_dispatch_contexts_follow_up_of (follow_up_of_dispatch_id=?)',
      'SEARCH r USING INDEX sqlite_autoindex_worker_terminal_resources_1 (id=?)',
      'SEARCH p USING PRIMARY KEY (dispatch_id=?)',
      'SEARCH s USING INDEX sqlite_autoindex_runs_1 (id=?) LEFT-JOIN',
      'SEARCH f USING INDEX sqlite_autoindex_federated_dispatches_1 (dispatch_id=?) LEFT-JOIN',
      'SEARCH w USING INDEX sqlite_autoindex_worker_dispatches_1 (dispatch_id=?) LEFT-JOIN',
      'SEARCH h USING INDEX sqlite_autoindex_worker_terminal_resources_1 (id=?) LEFT-JOIN',
      'SEARCH lineage USING INDEX sqlite_autoindex_worker_terminal_resources_1 (id=?) LEFT-JOIN'
    ])
  )

  const staleRows = queries.followUps(seeds)
  db.db.exec('ANALYZE')
  const freshRows = queries.followUps(seeds)
  const sortById = (rows: typeof staleRows) => rows.toSorted((a, b) => a.id.localeCompare(b.id))
  expect(sortById(staleRows)).toEqual(sortById(freshRows))
  const d19 = staleRows.find((row) => row.id === 'd19')
  const d20 = staleRows.find((row) => row.id === 'd20')
  const dPrior = staleRows.find((row) => row.id === 'd_prior')
  expect(d19?.next_dispatch_id).toBe('d20')
  expect(d20?.follow_up_of_dispatch_id).toBe('d19')
  expect(dPrior?.lineage_resource).toEqual({
    owner_dispatch_id: 'd200',
    origin_dispatch_id: 'd200'
  })
})
