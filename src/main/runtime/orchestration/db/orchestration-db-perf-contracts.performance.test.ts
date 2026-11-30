// Performance contracts for OrchestrationDb page cache, partial/covering indexes, bounded
// presentation-completion rebuilds, and maintenance shrink_memory gating.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../shared/agent-status/contracts/agent-status-freshness'
import { createCoreTablesSql } from './schema/create-core-tables-sql'
import { OrchestrationDb } from './orchestration-db'
import { withPresentationCompletionSource } from './dispatch-context/presentation-completion-source'
import { completionTable } from './dispatch-context/presentation-completion-schema'
import { OrchestrationDbMaintenance } from './maintenance/orchestration-db-maintenance'
import {
  approvalReportId,
  recentOpenApprovalReports
} from '../workers/approvals/worker-approval-report'
import {
  closedApproval,
  type WorkerApprovalPayload
} from '../../../../shared/orchestration/approvals/worker-approval-payload'

type CapturedQuery = { sql: string; plan: string[] }

function captureSelectPlans<T>(
  db: OrchestrationDb,
  run: () => T
): { result: T; queries: CapturedQuery[] } {
  const originalPrepare = db.db.prepare.bind(db.db)
  const capturedSql: string[] = []
  const spy = vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
    if (/^\s*SELECT\b/i.test(sql) && !/^\s*EXPLAIN\b/i.test(sql)) {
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

describe('orchestration db perf contracts', () => {
  const dbs: OrchestrationDb[] = []
  const tempDirs: string[] = []
  afterEach(() => {
    vi.useRealTimers()
    dbs.splice(0).forEach((db) => db.close())
    tempDirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
  })

  it('counts pending connector receipts using only their partial index after reopening a populated ledger', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-connector-receipt-index-'))
    tempDirs.push(dir)
    const filename = join(dir, 'orchestration.db')
    const original = new OrchestrationDb(filename)
    try {
      original.db.exec(`
        DROP INDEX idx_mutation_receipts_pending_caller;
        WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM ids WHERE n < 9000)
        INSERT INTO mutation_receipts (caller_fingerprint, request_id, method, payload_hash, state)
        SELECT 'connector:slack', 'history-' || n, 'connector.send', 'fixture', 'completed' FROM ids;
        INSERT INTO mutation_receipts (caller_fingerprint, request_id, method, payload_hash)
        VALUES ('connector:slack', 'active', 'connector.send', 'fixture');
      `)
    } finally {
      original.close()
    }

    const reopened = new OrchestrationDb(filename)
    dbs.push(reopened)
    const { result, queries } = captureSelectPlans(reopened, () =>
      reopened.countPendingMutationReceipts(['connector:slack'])
    )
    expect(result).toBe(1)
    expect(queries).toHaveLength(1)
    expect(queries[0]!.plan).toContainEqual(
      expect.stringContaining('idx_mutation_receipts_pending_caller')
    )
  })

  it('prunes once for a receipt group and rolls back when it cannot all fit', () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    const head = {
      callerFingerprint: 'ordinary-user',
      requestId: 'head',
      method: 'orchestration.send',
      payloadHash: 'hash'
    }
    const followUp = { ...head, requestId: 'follow-up' }
    db.db.exec(`
      WITH RECURSIVE ids(n) AS (
        SELECT 1 UNION ALL SELECT n + 1 FROM ids WHERE n < 9999
      )
      INSERT INTO mutation_receipts (caller_fingerprint, request_id, method, payload_hash)
      SELECT 'ordinary-user', 'held-' || n, 'orchestration.send', 'hash' FROM ids;
    `)
    const start = () => db.beginMutationReceipt(head, { carried: [followUp] })
    const prepare = vi.spyOn(db.db, 'prepare')
    expect(start).toThrow('The durable mutation ledger is full')
    expect(
      prepare.mock.calls.filter(([sql]) => sql.includes('DELETE FROM mutation_receipts'))
    ).toHaveLength(2)
    prepare.mockRestore()
    expect(db.countPendingMutationReceipts([head.callerFingerprint])).toBe(9999)
    expect(db.getMutationReceipt(head.callerFingerprint, head.requestId)).toBeUndefined()
    expect(db.getMutationReceipt(followUp.callerFingerprint, followUp.requestId)).toBeUndefined()

    db.discardPendingMutationReceipt(head.callerFingerprint, 'held-1')
    expect(start().disposition).toBe('started')
    expect(db.getMutationReceipt(followUp.callerFingerprint, followUp.requestId)?.state).toBe(
      'pending'
    )
    expect(db.countPendingMutationReceipts([head.callerFingerprint])).toBe(10_000)
  })

  it('configures a 32 MiB SQLite page cache and drops the superseded handle index without recreating it', () => {
    expect(createCoreTablesSql()).not.toContain('idx_worker_terminal_resources_handle')
    const dir = mkdtempSync(join(tmpdir(), 'orca-orch-db-reopen-'))
    tempDirs.push(dir)
    const filename = join(dir, 'orchestration.db')

    const first = new OrchestrationDb(filename)
    expect(Number(first.db.pragma('cache_size', { simple: true }))).toBe(-32768)
    // Simulate a legacy DB that still has the old index, then reopen to confirm upgrade drops it.
    first.db.exec(
      'CREATE INDEX idx_worker_terminal_resources_handle ON worker_terminal_resources(terminal_handle);'
    )
    first.close()

    const reopened = new OrchestrationDb(filename)
    dbs.push(reopened)
    expect(Number(reopened.db.pragma('cache_size', { simple: true }))).toBe(-32768)
    const indexes = reopened.db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'worker_terminal_resources'"
      )
      .all()
      .map((row) => String(row.name))
    expect(indexes).toContain('idx_worker_terminal_resources_handle_updated')
    expect(indexes).not.toContain('idx_worker_terminal_resources_handle')
  })

  it('reads recent open approval reports via idx_messages_stop_reports_type_seq without TEMP B-TREE', () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)

    const run = db.createRun({
      objective: 'approval plan check',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    const insertDispatch = db.db.prepare(
      `INSERT INTO dispatch_contexts (id, run_id, task_id, status, created_at)
       VALUES (?, ?, ?, 'dispatched', ?)`
    )
    insertDispatch.run('ctx_open', run.id, 'task_open', '2026-11-29T10:00:00.000Z')
    insertDispatch.run('ctx_closed', run.id, 'task_closed', '2026-11-29T10:00:00.000Z')

    const insertMessage = db.db.prepare(
      `INSERT INTO messages (id, run_id, from_handle, to_handle, subject, body, type, payload)
       VALUES (?, ?, 'worker_1', 'run:1', 'approval', '', 'escalation', ?)`
    )
    const makeOpen = (dispatchId: string, approvalId: string): WorkerApprovalPayload => ({
      v: 1,
      approvalId,
      state: 'open',
      worker: { handle: 'worker_1', dispatchId, taskId: `task_${dispatchId}` },
      summary: { title: 'Run command', detail: null, reason: null },
      allowedActions: ['allow', 'deny']
    })
    const closedOpen = makeOpen('ctx_closed', 'apr_closed')
    insertMessage.run(
      approvalReportId('ctx_closed', 'apr_closed', 'open'),
      run.id,
      JSON.stringify({ approval: closedOpen })
    )
    insertMessage.run(
      approvalReportId('ctx_closed', 'apr_closed', 'closed'),
      run.id,
      JSON.stringify({
        approval: closedApproval(closedOpen, {
          by: 'person',
          decision: 'allow',
          reason: null,
          reasonDelivered: false
        })
      })
    )
    insertMessage.run(
      approvalReportId('ctx_open', 'apr_open', 'open'),
      run.id,
      JSON.stringify({ approval: makeOpen('ctx_open', 'apr_open') })
    )

    const call = captureSelectPlans(db, () => recentOpenApprovalReports(db))
    expect(call.result.map((entry) => entry.approval.approvalId)).toEqual(['apr_open'])
    const approvalQuery = call.queries.find((q) =>
      q.sql.includes('idx_messages_stop_reports_type_seq')
    )
    expect(approvalQuery).toBeDefined()
    expect(
      approvalQuery!.plan.some((line) =>
        line.includes('SEARCH o USING INDEX idx_messages_stop_reports_type_seq (type=?)')
      )
    ).toBe(true)
    expect(approvalQuery!.plan.some((line) => line.includes('TEMP B-TREE'))).toBe(false)
  })

  it('bounds presentation completion rebuild using idx_dispatch_crew_recent across timestamp formats', () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)

    const now = Date.UTC(2026, 10, 29, 12, 0, 0)
    const oldIso = new Date(now - AGENT_STATUS_STALE_AFTER_MS - 10 * 86_400_000).toISOString()
    // Inside the 24h SQL cushion but older than AGENT_STATUS_STALE_AFTER_MS: JS filter must drop it.
    const cushionExpiredIso = new Date(now - AGENT_STATUS_STALE_AFTER_MS - 60_000).toISOString()
    const recentIso = new Date(now - 60_000).toISOString()
    const recentSqliteSpace = new Date(now - 120_000)
      .toISOString()
      .replace('T', ' ')
      .replace(/\.\d{3}Z$/, '')
    const recentOffset = '2026-11-29T19:55:00+08:00'

    const run = db.createRun({
      objective: 'completion bound check',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    const insert = db.db.prepare(
      `INSERT INTO dispatch_contexts (
        id, run_id, task_id, status, completed_at, created_at
      ) VALUES (?, ?, ?, 'completed', ?, ?)`
    )
    insert.run('ctx_old', run.id, 'task_old', oldIso, oldIso)
    insert.run('ctx_cushion_expired', run.id, 'task_cushion', cushionExpiredIso, cushionExpiredIso)
    insert.run('ctx_recent_iso', run.id, 'task_iso', recentIso, recentIso)
    insert.run('ctx_recent_sqlite', run.id, 'task_sqlite', recentSqliteSpace, recentSqliteSpace)
    insert.run('ctx_recent_offset', run.id, 'task_offset', recentOffset, recentOffset)

    const call = captureSelectPlans(db, () =>
      withPresentationCompletionSource(db.db, now, () => {
        const rows = db.db.prepare(`SELECT id FROM temp.${completionTable} ORDER BY id`).all()
        return rows.map((row) => String(row.id))
      })
    )
    expect(call.result).toEqual(['ctx_recent_iso', 'ctx_recent_offset', 'ctx_recent_sqlite'])
    const rebuildQuery = call.queries.find((q) => q.sql.includes('julianday(completed_at)'))
    expect(rebuildQuery).toBeDefined()
    expect(
      rebuildQuery!.plan.some((line) => line.includes('USING INDEX idx_dispatch_crew_recent'))
    ).toBe(true)
    expect(rebuildQuery!.plan.some((line) => line.startsWith('SCAN '))).toBe(false)
  })

  it('does not call shrink_memory on non-prune 60s maintenance passes', async () => {
    vi.useFakeTimers()
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)

    // Pre-record a recent prune so the next 60s ticks skip prune.
    db.db
      .prepare(
        `INSERT INTO orchestration_maintenance (id, pruned_at) VALUES (1, ?)
         ON CONFLICT(id) DO UPDATE SET pruned_at = excluded.pruned_at`
      )
      .run(Date.now())

    const maintenance = new OrchestrationDbMaintenance(db, () => false, {
      isLiveHandle: () => false,
      isLivePane: () => false,
      waitedMailboxes: () => []
    })
    const pragmaSpy = vi.spyOn(db.db, 'pragma')
    maintenance.start()
    try {
      // Advance past the 10s startup shrink and clear the spy before testing 60s maintenance passes.
      await vi.advanceTimersByTimeAsync(15_000)
      pragmaSpy.mockClear()

      // Four consecutive non-prune 60s passes (within the 5m write-idle window) must not flush cache.
      await vi.advanceTimersByTimeAsync(4 * 60_000)
      const nonPruneShrinks = pragmaSpy.mock.calls.filter(
        ([sql]) => typeof sql === 'string' && sql.includes('shrink_memory')
      ).length
      expect(nonPruneShrinks).toBe(0)
    } finally {
      await maintenance.stop()
    }
  })
})
