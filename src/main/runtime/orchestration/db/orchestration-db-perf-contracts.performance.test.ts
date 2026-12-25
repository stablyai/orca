// Performance contracts for OrchestrationDb page cache, partial/covering indexes, bounded
// presentation-completion rebuilds, and maintenance shrink_memory gating.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../shared/agent-status/contracts/agent-status-freshness'
import { createCoreTablesSql } from './schema/create-core-tables-sql'
import { OrchestrationDb } from './orchestration-db'
import {
  selectUndeliveredMailOwnership,
  selectUndeliveredUnreadMessageIds
} from './messages/undelivered-inbox-query'
import { withPresentationCompletionSource } from './dispatch-context/presentation-completion-source'
import { completionTable } from './dispatch-context/presentation-completion-schema'
import { OrchestrationDbMaintenance } from './maintenance/orchestration-db-maintenance'
import { evaluateDagConvergence } from '../coordinator/coordinator-dag-convergence'
import { installProjectionInvalidations } from '../crew/orchestration-projection-invalidations'
import { readProjectionDebt } from '../crew/orchestration-projection-debt'
import { readCrewApprovals } from '../crew/crew-query'
import {
  approvalReportId,
  recentOpenApprovalReports
} from '../workers/approvals/worker-approval-report'
import {
  closedApproval,
  type WorkerApprovalPayload
} from '../../../../shared/orchestration/approvals/worker-approval-payload'
import { structuredWorkerOwesWork } from '../terminal-authority/structured-sessions/structured-worker-custody'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'

type CapturedQuery = { sql: string; plan: string[] }

function captureSelectPlans<T>(
  db: OrchestrationDb,
  run: () => T
): { result: T; queries: CapturedQuery[] } {
  const originalPrepare = db.db.prepare.bind(db.db)
  const capturedSql: string[] = []
  const spy = vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
    if (/^\s*(?:SELECT|WITH)\b/i.test(sql) && !/^\s*EXPLAIN\b/i.test(sql)) {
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

  it('reads warm projection debt and its external revision in one SQLite statement', () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    installProjectionInvalidations(db)
    const { result, queries } = captureSelectPlans(db, () => readProjectionDebt(db))
    expect(result.queued).toBe(false)
    expect(queries).toHaveLength(1)
    expect(queries[0]?.sql).toContain('orchestration_cache_revisions')
  })

  it('configures a 32 MiB SQLite page cache and drops the superseded handle indexes without recreating them', () => {
    expect(createCoreTablesSql()).not.toContain('idx_worker_terminal_resources_handle')
    const dir = mkdtempSync(join(tmpdir(), 'orca-orch-db-reopen-'))
    tempDirs.push(dir)
    const filename = join(dir, 'orchestration.db')

    const first = new OrchestrationDb(filename)
    expect(Number(first.db.pragma('cache_size', { simple: true }))).toBe(-32768)
    // Simulate a legacy DB that still has the old indexes, then reopen to confirm upgrade drops them.
    first.db.exec(
      `CREATE INDEX idx_worker_terminal_resources_handle ON worker_terminal_resources(terminal_handle);
       CREATE INDEX idx_worker_terminal_resources_handle_updated
         ON worker_terminal_resources(terminal_handle, updated_at DESC);`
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
    expect(indexes).toContain('idx_worker_terminal_resources_handle_current')
    expect(indexes).not.toContain('idx_worker_terminal_resources_handle')
    expect(indexes).not.toContain('idx_worker_terminal_resources_handle_updated')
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

  // Stale sqlite_stat1 must not nest the grouped scan per report (#72351).
  it('reads crew approvals grouped first, then each newest report by rowid', () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)

    const run = db.createRun({
      objective: 'crew approvals plan check',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    db.db
      .prepare(
        `INSERT INTO dispatch_contexts (id, run_id, task_id, status, created_at)
         VALUES ('ctx_open', ?, 'task_open', 'dispatched', '2026-12-01T00:00:00.000Z')`
      )
      .run(run.id)
    const insertMessage = db.db.prepare(
      `INSERT INTO messages (id, run_id, from_handle, to_handle, subject, body, type, payload)
       VALUES (?, ?, 'worker_1', ?, 'approval', '', 'escalation', ?)`
    )
    const payload = (approvalId: string): WorkerApprovalPayload => ({
      v: 1,
      approvalId,
      state: 'open',
      worker: { handle: 'worker_1', dispatchId: 'ctx_open', taskId: 'task_open' },
      summary: { title: 'Run command', detail: null, reason: null },
      allowedActions: ['allow', 'deny']
    })
    db.db.exec('BEGIN')
    for (let i = 0; i < 120; i += 1) {
      if (i === 20) {
        db.db.exec('COMMIT; ANALYZE; BEGIN')
      }
      const open = payload(`apr_${i}`)
      insertMessage.run(
        approvalReportId('ctx_open', open.approvalId, 'open'),
        run.id,
        `run:${run.id}`,
        JSON.stringify({ approval: open })
      )
      insertMessage.run(
        approvalReportId('ctx_open', open.approvalId, 'closed'),
        run.id,
        `run:${run.id}`,
        JSON.stringify({
          approval: closedApproval(open, {
            by: 'person',
            decision: 'allow',
            reason: null,
            reasonDelivered: false
          })
        })
      )
    }
    db.db.exec('COMMIT')

    const call = captureSelectPlans(db, () => readCrewApprovals(db, [`run:${run.id}`]))
    expect(call.result).toHaveLength(100)
    expect(call.queries).toHaveLength(1)
    expect(
      call.queries[0]!.plan.filter((line) => /^(SEARCH|SCAN) (newest|reports)\b/.test(line))
    ).toEqual(['SCAN newest', 'SEARCH reports USING INTEGER PRIMARY KEY (rowid=?)'])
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
    const countShrinks = (): number =>
      pragmaSpy.mock.calls.filter(
        ([sql]) => typeof sql === 'string' && sql.includes('shrink_memory')
      ).length
    maintenance.start()
    try {
      // Advance past the 10s startup shrink only, then cover the first minute and four non-prune 60s passes while reads stay active.
      await vi.advanceTimersByTimeAsync(15_000)
      expect(countShrinks()).toBe(1)
      pragmaSpy.mockClear()

      // Active primary-connection reads across the first minute and 65s-spaced writes must keep SQLite pages warm.
      for (let tick = 0; tick < 10; tick += 1) {
        await vi.advanceTimersByTimeAsync(30_000)
        db.getDispatchContextById('active-reader-probe')
        if (tick % 2 === 1) {
          db.withoutWorkerStatusNotice(() => {})
        }
      }
      expect(countShrinks()).toBe(0)

      // Once reads and writes stop for 60s, the idle shrink timer releases the page cache once.
      await vi.advanceTimersByTimeAsync(60_000)
      expect(countShrinks()).toBe(1)

      // Background non-prune maintenance probes alone must not rearm idle shrinking.
      await vi.advanceTimersByTimeAsync(2 * 60_000)
      expect(countShrinks()).toBe(1)

      // A subsequent read-only burst after idle must rearm the timer and shrink once quiet again.
      db.getDispatchContextById('post-idle-read-burst')
      await vi.advanceTimersByTimeAsync(30_000)
      expect(countShrinks()).toBe(1)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(countShrinks()).toBe(2)
    } finally {
      await maintenance.stop()
    }
  })

  // Perf contract (follow-up to #54727 — coordinator full-table listTasks stall on 743 MB DB):
  // status counts must use covering indexes without materializing task spec payloads.
  it('counts task statuses via covering index without calling listTasks in evaluateDagConvergence', () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)

    const run = db.createRun({
      objective: 'task-status-count-perf',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    const t1 = db.createTask({ runId: run.id, spec: 'x'.repeat(4096) })
    const t2 = db.createTask({ runId: run.id, spec: 'y'.repeat(4096) })
    db.db.prepare("UPDATE tasks SET status = 'completed' WHERE id = ?").run(t1.id)
    db.db.prepare("UPDATE tasks SET status = 'blocked' WHERE id = ?").run(t2.id)

    const allCounts = captureSelectPlans(db, () => db.countTasksByStatus())
    expect(allCounts.result).toEqual({
      pending: 0,
      ready: 0,
      dispatched: 0,
      completed: 1,
      failed: 0,
      blocked: 1
    })
    expect(
      allCounts.queries[0]?.plan.some((line) => line.includes('COVERING INDEX idx_tasks_status'))
    ).toBe(true)

    const singleStatus = captureSelectPlans(db, () => db.countTasksWithStatus('blocked'))
    expect(singleStatus.result).toBe(1)
    expect(
      singleStatus.queries[0]?.plan.some(
        (line) =>
          line.includes('SEARCH tasks USING COVERING INDEX idx_tasks_status') &&
          line.includes('status=?')
      )
    ).toBe(true)

    const listTasksSpy = vi.spyOn(db, 'listTasks')
    const logs: string[] = []
    expect(evaluateDagConvergence(db, (msg) => logs.push(msg))).toBe('active')
    expect(listTasksSpy).not.toHaveBeenCalled()
    expect(logs[0]).toContain('Stuck: 1 tasks blocked')

    db.db.prepare("UPDATE tasks SET status = 'failed' WHERE id = ?").run(t2.id)
    expect(evaluateDagConvergence(db, () => {})).toBe('all-done')
    expect(db.listTaskIdsByStatus('failed')).toEqual([t2.id])
    expect(listTasksSpy).not.toHaveBeenCalled()
  })

  it('lists unread bot requests via idx_bot_requests_to_bot and covering partial idx_messages_unread_id', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-orch-db-unread-bot-req-'))
    tempDirs.push(dir)
    const filename = join(dir, 'orchestration.db')

    const initial = new OrchestrationDb(filename)
    const run = initial.createRun({
      objective: 'unread bot request plan check',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    const insertMessage = initial.db.prepare(
      `INSERT INTO messages (id, run_id, from_handle, to_handle, subject, body, type, read)
       VALUES (?, ?, 'bot_src', 'orca_session_id:chat_1', 'ask', '', 'question', ?)`
    )
    const insertRequest = initial.db.prepare(
      `INSERT INTO bot_requests (message_id, root_key, from_bot_id, to_bot_id, purpose, depth, record)
       VALUES (?, 'root_1', 'bot_src', ?, 'question', 1, '{}')`
    )
    insertMessage.run('msg_unread_open', run.id, 0)
    insertRequest.run('msg_unread_open', 'bot_hot')
    insertMessage.run('msg_read_open', run.id, 1)
    insertRequest.run('msg_read_open', 'bot_hot')
    insertMessage.run('msg_unread_answered', run.id, 0)
    insertRequest.run('msg_unread_answered', 'bot_hot')
    initial.recordBotRequestOutcome('msg_unread_answered', 'answered')
    insertMessage.run('msg_other_bot', run.id, 0)
    insertRequest.run('msg_other_bot', 'bot_other')
    // Simulate a pre-upgrade database that lacked both indexes before reopening.
    initial.db.exec('DROP INDEX idx_bot_requests_to_bot; DROP INDEX idx_messages_unread_id;')
    initial.close()

    const db = new OrchestrationDb(filename)
    dbs.push(db)

    const call = captureSelectPlans(db, () => db.listUnreadBotRequests('bot_hot'))
    expect(call.result.map((entry) => entry.request.message_id)).toEqual(['msg_unread_open'])
    expect(call.result.map((entry) => entry.message.id)).toEqual(['msg_unread_open'])
    const joinQuery = call.queries.find((q) => q.sql.includes('FROM bot_requests r'))
    expect(joinQuery).toBeDefined()
    expect(
      joinQuery!.plan.some((line) =>
        line.includes('SEARCH r USING INDEX idx_bot_requests_to_bot (to_bot_id=?)')
      )
    ).toBe(true)
    expect(
      joinQuery!.plan.some((line) =>
        line.includes('SEARCH m USING COVERING INDEX idx_messages_unread_id (id=?)')
      )
    ).toBe(true)
    expect(joinQuery!.plan.some((line) => line.startsWith('SCAN '))).toBe(false)
  })

  it('installs idx_dispatch_contexts_active_incarnation on upgrade of populated dispatch_contexts and serves structuredWorkerOwesWork via covering index', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-orch-db-active-incarnation-'))
    tempDirs.push(dir)
    const filename = join(dir, 'orchestration.db')

    const seed = new OrchestrationDb(filename)
    const run = seed.createRun({
      objective: 'active incarnation covering index contract',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    const insertDispatch = seed.db.prepare(
      `INSERT INTO dispatch_contexts (
        id, run_id, task_id, process_incarnation, status, created_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, '2026-12-01T00:00:00.000Z', ?)`
    )
    seed.db.exec('BEGIN IMMEDIATE')
    for (let i = 0; i < 1_000; i += 1) {
      const active = i < 50
      insertDispatch.run(
        `ctx_hist_${i}`,
        run.id,
        `task_hist_${i}`,
        `structured:sess_${i}`,
        active ? 'dispatched' : 'completed',
        active ? null : '2026-12-01T00:05:00.000Z'
      )
    }
    seed.db
      .prepare(
        `INSERT INTO worker_terminal_resources (
          id, origin_dispatch_id, owner_dispatch_id, terminal_handle, pane_key,
          process_incarnation, host_scope, ownership_state, release_state
        ) VALUES
          ('res_idle', 'ctx_hist_999', 'ctx_hist_999', 'term_idle', 'tab_i:leaf_i', 'structured:sess_idle', '{"kind":"local","hostId":"local"}', 'owned', 'not_requested'),
          ('res_busy', 'ctx_hist_0', 'ctx_hist_0', 'term_busy', 'tab_b:leaf_b', 'structured:sess_0', '{"kind":"local","hostId":"local"}', 'owned', 'not_requested')`
      )
      .run()
    seed.db.exec('COMMIT')
    // Simulate upgrading an existing pre-index DB on disk.
    seed.db.exec('DROP INDEX IF EXISTS idx_dispatch_contexts_active_incarnation')
    seed.close()

    const reopened = new OrchestrationDb(filename)
    dbs.push(reopened)

    const location = {
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      workspaceId: 'ws_perf',
      worktreePath: '/tmp',
      wslDistro: null,
      workspaceKind: 'git-worktree'
    } as const
    const idleCheck = captureSelectPlans(reopened, () =>
      structuredWorkerOwesWork(reopened, { sessionId: 'sess_idle', location })
    )
    expect(idleCheck.result).toBe(false)
    const dispatchQuery = idleCheck.queries.find((q) => q.sql.includes('FROM dispatch_contexts'))
    expect(dispatchQuery).toBeDefined()
    expect(
      dispatchQuery!.plan.some((line) =>
        line.includes(
          'SEARCH dispatch_contexts USING COVERING INDEX idx_dispatch_contexts_active_incarnation (process_incarnation=? AND status=?)'
        )
      )
    ).toBe(true)
    expect(dispatchQuery!.plan.some((line) => line.includes('idx_dispatch_status'))).toBe(false)
    expect(dispatchQuery!.plan.some((line) => line.startsWith('SCAN '))).toBe(false)

    expect(structuredWorkerOwesWork(reopened, { sessionId: 'sess_0', location })).toBe(true)
  })

  it('serves hasOpenChildBotRequest and listOpenBotHandoffs from open_bot_requests without scanning settled history', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-orch-db-open-child-plan-'))
    tempDirs.push(dir)
    const db = new OrchestrationDb(join(dir, 'orchestration.db'))
    dbs.push(db)
    const run = db.createRun({
      objective: 'open child and open handoff plan check',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    const insertMessage = db.db.prepare(
      `INSERT INTO messages (id, run_id, from_handle, to_handle, subject, body, type, read)
       VALUES (?, ?, ?, ?, 'ask', '', 'handoff', 1)`
    )
    const insertRequest = db.db.prepare(
      `INSERT INTO bot_requests (message_id, root_key, from_bot_id, to_bot_id, purpose, depth, record)
       VALUES (?, 'root_1', ?, ?, 'handoff', 1, ?)`
    )
    const insertOutcome = db.db.prepare(
      `INSERT INTO bot_request_outcomes (message_id, outcome) VALUES (?, 'answered')`
    )
    db.db.exec('BEGIN IMMEDIATE')
    for (let i = 0; i < 2_000; i += 1) {
      const id = `msg_settled_${i}`
      insertMessage.run(id, run.id, 'orca_session_id:chat_hot', 'orca_session_id:chat_target')
      insertRequest.run(id, 'bot_hot', 'bot_target', JSON.stringify({ answersRequest: 'parent_x' }))
      insertOutcome.run(id)
    }
    db.db.exec('COMMIT')

    const childCall = captureSelectPlans(db, () =>
      db.hasOpenChildBotRequest({
        fromBotId: 'bot_hot',
        fromHandles: ['orca_session_id:chat_hot'],
        parentId: 'parent_x'
      })
    )
    expect(childCall.result).toBe(false)
    const childQuery = childCall.queries.find((q) => q.sql.includes('FROM open_bot_requests obr'))
    expect(childQuery).toBeDefined()
    const obrIndex = childQuery!.plan.findIndex((line) =>
      line.includes('SEARCH obr USING PRIMARY KEY (from_handle=?)')
    )
    const brIndex = childQuery!.plan.findIndex((line) => line.includes('SEARCH br '))
    expect(obrIndex).toBeGreaterThan(-1)
    expect(brIndex).toBeGreaterThan(obrIndex)
    expect(childQuery!.plan.some((line) => line.includes('idx_bot_requests_pair'))).toBe(false)

    const dropCall = captureSelectPlans(db, () => db.listOpenBotHandoffs('bot_target'))
    expect(dropCall.result).toEqual([])
    const dropQuery = dropCall.queries.find((q) => q.sql.includes('FROM open_bot_requests obr'))
    expect(dropQuery).toBeDefined()
    const dropObrIndex = dropQuery!.plan.findIndex((line) => line.includes('obr'))
    const dropRIndex = dropQuery!.plan.findIndex((line) => line.includes('SEARCH r '))
    expect(dropObrIndex).toBeGreaterThan(-1)
    expect(dropRIndex).toBeGreaterThan(dropObrIndex)
    expect(dropQuery!.plan[dropRIndex]).toContain('message_id=?')

    // Verify ID-only mail selection selects only `id` without hydrating message bodies.
    db.insertMessage({
      from: 'orca_session_id:other',
      to: 'orca_session_id:chat_hot',
      subject: 'reply',
      body: 'x'.repeat(8192),
      type: 'status',
      runId: run.id
    })
    const idsCall = captureSelectPlans(db, () =>
      selectUndeliveredUnreadMessageIds(db, 'orca_session_id:chat_hot', {
        excludeTypes: ['heartbeat'],
        limit: 50
      })
    )
    expect(idsCall.result).toHaveLength(1)
    expect(idsCall.queries.every((q) => !q.sql.includes('SELECT *'))).toBe(true)
  })

  it('finds urgent mail through idx_messages_mail_wake_candidate in sequence order without TEMP B-TREE', () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    const { queries } = captureSelectPlans(db, () =>
      selectUndeliveredMailOwnership(db, 'orca_session_id:chat', undefined, {
        urgentOnly: true,
        afterSequence: 1,
        limit: 50
      })
    )
    expect(queries).toHaveLength(1)
    expect(queries[0]!.plan[0]).toBe(
      'SEARCH messages USING INDEX idx_messages_mail_wake_candidate (to_handle=? AND rowid>?)'
    )
    expect(queries[0]!.plan.some((line) => line.includes('TEMP B-TREE'))).toBe(false)
  })

  it('drops idx_messages_undelivered_urgent on open and returns the same urgent mail in order', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-orch-db-drop-urgent-index-'))
    tempDirs.push(dir)
    const filename = join(dir, 'orchestration.db')

    const initial = new OrchestrationDb(filename)
    const run = initial.createRun({
      objective: 'drop urgent index upgrade check',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    const insertMessage = initial.db.prepare(
      `INSERT INTO messages (
        id, run_id, delivery_contract, from_handle, to_handle, subject, body,
        type, priority, read, delivered_at, pointer_enter_pending
      ) VALUES (?, ?, 'current_delivery', 'orca_session_id:peer', ?, 's', 'b', ?, ?, ?, ?, 0)`
    )
    insertMessage.run(
      'msg_before_cursor',
      run.id,
      'orca_session_id:chat',
      'question',
      'normal',
      0,
      null
    )
    insertMessage.run(
      'msg_normal_held',
      run.id,
      'orca_session_id:chat',
      'status',
      'normal',
      0,
      null
    )
    insertMessage.run('msg_question', run.id, 'orca_session_id:chat', 'question', 'normal', 0, null)
    insertMessage.run(
      'msg_urgent_status',
      run.id,
      'orca_session_id:chat',
      'status',
      'urgent',
      0,
      null
    )
    insertMessage.run(
      'msg_escalation',
      run.id,
      'orca_session_id:chat',
      'escalation',
      'normal',
      0,
      null
    )
    insertMessage.run(
      'msg_delivered_question',
      run.id,
      'orca_session_id:chat',
      'question',
      'normal',
      0,
      '2026-12-20T00:00:00.000Z'
    )
    insertMessage.run(
      'msg_read_urgent',
      run.id,
      'orca_session_id:chat',
      'status',
      'urgent',
      1,
      null
    )
    insertMessage.run(
      'msg_other_mailbox',
      run.id,
      'orca_session_id:other',
      'question',
      'urgent',
      0,
      null
    )
    // Simulate an hourly-build DB that still carries the dropped partial index.
    initial.db.exec(`CREATE INDEX IF NOT EXISTS idx_messages_undelivered_urgent
      ON messages(to_handle, sequence)
      WHERE read = 0 AND delivered_at IS NULL AND pointer_enter_pending = 0
        AND delivery_contract = 'current_delivery'
        AND (type IN ('escalation', 'question') OR priority = 'urgent')`)
    initial.close()

    const reopened = new OrchestrationDb(filename)
    dbs.push(reopened)
    const indexes = reopened.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'messages'")
      .all()
      .map((row) => String(row.name))
    expect(indexes).toContain('idx_messages_mail_wake_candidate')
    expect(indexes).not.toContain('idx_messages_undelivered_urgent')

    const rows = selectUndeliveredMailOwnership(reopened, 'orca_session_id:chat', undefined, {
      urgentOnly: true,
      afterSequence: 1,
      limit: 50
    })
    expect(rows.map((row) => [row.id, row.sequence])).toEqual([
      ['msg_question', 3],
      ['msg_urgent_status', 4],
      ['msg_escalation', 5]
    ])
  })
})
