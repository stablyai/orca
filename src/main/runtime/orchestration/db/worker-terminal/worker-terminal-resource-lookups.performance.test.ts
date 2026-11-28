// Fleet-scale stall fix: listWorkerTerminalResourcesByIncarnationPrefix, workerResourceForPane,
// and worker-terminal-user-keep leaf fallback previously ran full `SCAN worker_terminal_resources`
// queries on the Electron main thread (because `substr(process_incarnation, ...)` bypassed
// `idx_worker_terminal_resources_identity` and missing `pane_key IS NOT NULL` bypassed partial
// index `idx_crew_resource_leaf`). Guards that all three seek via existing indexes.
import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { WORKER_RESOURCE_FOR_PANE_SQL } from '../../workers/lifecycle/worker-created-terminal-owner'
import { WORKER_TERMINAL_INCARNATION_PREFIX_SQL } from './worker-terminal-transfer'
import { workerTerminalLeafResourcesSql } from './worker-terminal-user-keep'

function planDetails(db: OrchestrationDb, sql: string, ...params: string[]): string[] {
  return db.db
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all(...params)
    .map((row) => String(row.detail ?? ''))
}

describe('worker_terminal_resources indexed lookup performance contract', () => {
  const dbs: OrchestrationDb[] = []
  afterEach(() => dbs.splice(0).forEach((db) => db.close()))

  it('seeks by process_incarnation prefix and pane_key leaf indexes without table scans', () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)

    const insertResource = db.db.prepare(
      `INSERT INTO worker_terminal_resources (
         id, origin_dispatch_id, owner_dispatch_id, prior_owner_dispatch_ids,
         terminal_handle, pane_key, process_incarnation, host_scope,
         ownership_state, release_state, created_at, updated_at
       ) VALUES (?, ?, ?, '[]', ?, ?, ?, 'local', 'owned', 'not_requested', ?, ?)`
    )
    for (let i = 0; i < 100; i += 1) {
      const ts = `2026-11-28 00:00:${String(i % 60).padStart(2, '0')}`
      insertResource.run(
        `wtr_pty_${i}`,
        `ctx_pty_${i}`,
        `ctx_pty_${i}`,
        `term_${i}`,
        `tab-${i}:pane-${i}`,
        `pty:${i}`,
        ts,
        ts
      )
    }
    const targetLeaf = '11111111-1111-4111-8111-111111111111'
    insertResource.run(
      'wtr_s1',
      'ctx_s1',
      'ctx_s1',
      'structworker_1',
      `tab-old:${targetLeaf}`,
      'structured:session-1',
      '2026-11-28 01:00:00',
      '2026-11-28 01:00:00'
    )
    insertResource.run(
      'wtr_s2',
      'ctx_s2',
      'ctx_s2',
      'structworker_2',
      'tab-other:22222222-2222-4222-8222-222222222222',
      'structured:session-2',
      '2026-11-28 02:00:00',
      '2026-11-28 02:00:00'
    )
    // Boundary sentinel immediately after 'structured:' in BINARY collation must not match.
    insertResource.run(
      'wtr_sentinel',
      'ctx_sentinel',
      'ctx_sentinel',
      'term_sentinel',
      null,
      'structured;not-a-match',
      '2026-11-28 03:00:00',
      '2026-11-28 03:00:00'
    )

    const prefixPlan = planDetails(
      db,
      WORKER_TERMINAL_INCARNATION_PREFIX_SQL,
      'structured:',
      'structured;'
    )
    expect(prefixPlan).toContain(
      'SEARCH worker_terminal_resources USING INDEX idx_worker_terminal_resources_identity (process_incarnation>? AND process_incarnation<?)'
    )
    expect(prefixPlan.some((line) => line.startsWith('SCAN '))).toBe(false)

    const panePlan = planDetails(
      db,
      WORKER_RESOURCE_FOR_PANE_SQL,
      `tab-new:${targetLeaf}`,
      targetLeaf
    )
    expect(panePlan).toContain(
      'SEARCH worker_terminal_resources USING INDEX idx_worker_terminal_resources_pane (pane_key=?)'
    )
    expect(panePlan).toContain(
      'SEARCH worker_terminal_resources USING INDEX idx_crew_resource_leaf (<expr>=?)'
    )
    expect(panePlan.some((line) => line.startsWith('SCAN '))).toBe(false)

    const keepPlan = planDetails(
      db,
      workerTerminalLeafResourcesSql("ownership_state = 'owned' AND release_state != 'released'"),
      targetLeaf
    )
    expect(keepPlan).toContain(
      'SEARCH worker_terminal_resources USING INDEX idx_crew_resource_leaf (<expr>=?)'
    )
    expect(keepPlan.some((line) => line.startsWith('SCAN '))).toBe(false)

    // Correctness control: returns only prefix matches in newest-first order and excludes boundary sentinel.
    const matched = db.listWorkerTerminalResourcesByIncarnationPrefix('structured:')
    expect(matched.map((row) => row.id)).toEqual(['wtr_s2', 'wtr_s1'])
    expect(db.listWorkerTerminalResourcesByIncarnationPrefix('')).toHaveLength(103)
    expect(db.keepWorkerTerminalOpen(`tab-reminted:${targetLeaf}`)).toBe(1)
  })
})
