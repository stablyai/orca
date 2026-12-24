// Fleet-scale stall fix: listWorkerTerminalResourcesByIncarnationPrefix, bindTerminalToCallingWorker's
// pane fallback, and keepWorkerTerminalOpen's leaf fallback previously ran full
// `SCAN worker_terminal_resources` queries on the Electron main thread (because
// `substr(process_incarnation, ...)` bypassed `idx_worker_terminal_resources_identity` and missing
// `pane_key IS NOT NULL` bypassed partial index `idx_crew_resource_leaf`). Guards that all three
// production entrypoints seek via existing indexes with zero full table scans.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { listWorkerBoundTerminals } from './worker-bound-terminals'
import { bindTerminalToCallingWorker } from '../../workers/lifecycle/worker-created-terminal-owner'

type CapturedQuery = { sql: string; plan: string[] }

function captureWorkerTerminalSelectPlans<T>(
  db: OrchestrationDb,
  run: () => T
): { result: T; queries: CapturedQuery[] } {
  const originalPrepare = db.db.prepare.bind(db.db)
  const capturedSql: string[] = []
  const spy = vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
    if (
      /^\s*SELECT\b/i.test(sql) &&
      /\bFROM\s+worker_terminal_resources\b/i.test(sql) &&
      !/^\s*EXPLAIN\b/i.test(sql)
    ) {
      capturedSql.push(sql)
    }
    return originalPrepare(sql)
  })
  let result: T
  try {
    result = run()
  } finally {
    spy.mockRestore()
  }
  const queries = capturedSql.map((sql) => ({
    sql,
    plan: originalPrepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all()
      .map((row) => String(row.detail ?? ''))
  }))
  return { result, queries }
}

function seedFixture(db: OrchestrationDb, targetLeaf: string): void {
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
  insertResource.run(
    'wtr_null',
    'ctx_null',
    'ctx_null',
    'term_null',
    null,
    null,
    '2026-11-28 04:00:00',
    '2026-11-28 04:00:00'
  )
  insertResource.run(
    'wtr_d7fe',
    'ctx_d7fe',
    'ctx_d7fe',
    'term_d7fe',
    null,
    'edge:\ud7fe:hit',
    '2026-11-28 05:00:00',
    '2026-11-28 05:00:00'
  )
  insertResource.run(
    'wtr_d7ff',
    'ctx_d7ff',
    'ctx_d7ff',
    'term_d7ff',
    null,
    'edge:\ud7ff:hit',
    '2026-11-28 06:00:00',
    '2026-11-28 06:00:00'
  )
  insertResource.run(
    'wtr_emoji',
    'ctx_emoji',
    'ctx_emoji',
    'term_emoji',
    null,
    'emoji:🚀:hit',
    '2026-11-28 07:00:00',
    '2026-11-28 07:00:00'
  )
}

describe('worker_terminal_resources indexed lookup performance contract', () => {
  const dbs: OrchestrationDb[] = []
  afterEach(() => dbs.splice(0).forEach((db) => db.close()))

  it('seeks via existing indexes across all three production lookup paths without table scans', () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    const targetLeaf = '11111111-1111-4111-8111-111111111111'
    seedFixture(db, targetLeaf)
    const remintedPane = `tab-reminted:${targetLeaf}`

    // 1. Production prefix lookup uses range search on idx_worker_terminal_resources_incarnation_current.
    const prefixCall = captureWorkerTerminalSelectPlans(db, () =>
      db.listWorkerTerminalResourcesByIncarnationPrefix('structured:')
    )
    expect(prefixCall.result.map((row) => row.id)).toEqual(['wtr_s2', 'wtr_s1'])
    expect(prefixCall.queries).toHaveLength(1)
    expect(prefixCall.queries[0]!.plan).toContain(
      'SEARCH worker_terminal_resources USING INDEX idx_worker_terminal_resources_incarnation_current (process_incarnation>? AND process_incarnation<?)'
    )
    expect(prefixCall.queries[0]!.plan.some((line) => line.startsWith('SCAN '))).toBe(false)

    // 1b. Exact handle and incarnation lookups read the current row off the index, without TEMP B-TREE sorts.
    const byHandleCall = captureWorkerTerminalSelectPlans(db, () =>
      db.getWorkerTerminalResourceByHandle('structworker_1')
    )
    expect(byHandleCall.result?.id).toBe('wtr_s1')
    expect(byHandleCall.queries).toHaveLength(1)
    expect(byHandleCall.queries[0]!.plan).toContain(
      'SEARCH worker_terminal_resources USING INDEX idx_worker_terminal_resources_handle_current (terminal_handle=?)'
    )
    expect(byHandleCall.queries[0]!.plan.some((line) => line.includes('TEMP B-TREE'))).toBe(false)

    const byIncarnationCall = captureWorkerTerminalSelectPlans(db, () =>
      db.getWorkerTerminalResourceByProcessIncarnation('structured:session-1')
    )
    expect(byIncarnationCall.result?.id).toBe('wtr_s1')
    expect(byIncarnationCall.queries).toHaveLength(1)
    expect(byIncarnationCall.queries[0]!.plan).toContain(
      'SEARCH worker_terminal_resources USING INDEX idx_worker_terminal_resources_incarnation_current (process_incarnation=?)'
    )
    expect(byIncarnationCall.queries[0]!.plan.some((line) => line.includes('TEMP B-TREE'))).toBe(
      false
    )

    // 2. Production pane-owner fallback (stale terminal handle -> reminted pane leaf lookup) uses MULTI-INDEX OR.
    const bindCall = captureWorkerTerminalSelectPlans(db, () => {
      bindTerminalToCallingWorker(
        {
          getExistingOrchestrationDb: () => db,
          getTerminalPaneKey: (handle) =>
            handle === 'child_term' ? 'tab-child:33333333-3333-4333-8333-333333333333' : null,
          getTerminalHandleForPaneKey: (paneKey) =>
            paneKey === `tab-old:${targetLeaf}` ? 'structworker_1' : null
        },
        {
          caller: { kind: 'local-cli' },
          orchestrationCompatibilityEvidence: {
            terminalHandle: 'stale_handle',
            paneKey: remintedPane
          }
        },
        'child_term',
        false
      )
    })
    const paneFallbackQuery = bindCall.queries.find((query) =>
      query.plan.some((line) => line.includes('idx_crew_resource_leaf'))
    )
    expect(paneFallbackQuery).toBeDefined()
    expect(paneFallbackQuery!.plan).toContain(
      'SEARCH worker_terminal_resources USING INDEX idx_worker_terminal_resources_pane (pane_key=?)'
    )
    expect(paneFallbackQuery!.plan).toContain(
      'SEARCH worker_terminal_resources USING INDEX idx_crew_resource_leaf (<expr>=?)'
    )
    for (const query of bindCall.queries) {
      expect(query.plan.some((line) => line.startsWith('SCAN '))).toBe(false)
    }
    expect(listWorkerBoundTerminals(db, 'ctx_s1').map((row) => row.terminal_handle)).toEqual([
      'child_term'
    ])

    // 3. Production user-keep leaf fallback uses partial index idx_crew_resource_leaf without a table scan.
    const keepCall = captureWorkerTerminalSelectPlans(db, () =>
      db.keepWorkerTerminalOpen(remintedPane)
    )
    expect(keepCall.result).toBe(1)
    const leafFallbackQuery = keepCall.queries.find((query) =>
      query.plan.some((line) => line.includes('idx_crew_resource_leaf'))
    )
    expect(leafFallbackQuery).toBeDefined()
    expect(leafFallbackQuery!.plan).toContain(
      'SEARCH worker_terminal_resources USING INDEX idx_crew_resource_leaf (<expr>=?)'
    )
    for (const query of keepCall.queries) {
      expect(query.plan.some((line) => line.startsWith('SCAN '))).toBe(false)
    }
  })

  it('preserves exact prefix boundaries across empty, null, 0xd7ff cutoff, and surrogate prefixes', () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    seedFixture(db, '11111111-1111-4111-8111-111111111111')

    // Empty prefix returns every non-null process_incarnation row and excludes null rows.
    const allNonNull = db.listWorkerTerminalResourcesByIncarnationPrefix('')
    expect(allNonNull).toHaveLength(106)
    expect(allNonNull.some((row) => row.id === 'wtr_null')).toBe(false)

    // Just below the 0xd7ff cutoff still uses the indexed range scan without spilling into 0xd7ff.
    const d7feCall = captureWorkerTerminalSelectPlans(db, () =>
      db.listWorkerTerminalResourcesByIncarnationPrefix('edge:\ud7fe')
    )
    expect(d7feCall.result.map((row) => row.id)).toEqual(['wtr_d7fe'])
    expect(d7feCall.queries[0]!.plan).toContain(
      'SEARCH worker_terminal_resources USING INDEX idx_worker_terminal_resources_incarnation_current (process_incarnation>? AND process_incarnation<?)'
    )
    expect(d7feCall.queries[0]!.plan.some((line) => line.startsWith('SCAN '))).toBe(false)

    // At 0xd7ff and for surrogate-pair prefixes, the fallback branch still returns exact matches.
    expect(
      db.listWorkerTerminalResourcesByIncarnationPrefix('edge:\ud7ff').map((row) => row.id)
    ).toEqual(['wtr_d7ff'])
    expect(
      db.listWorkerTerminalResourcesByIncarnationPrefix('emoji:🚀').map((row) => row.id)
    ).toEqual(['wtr_emoji'])
  })
})
