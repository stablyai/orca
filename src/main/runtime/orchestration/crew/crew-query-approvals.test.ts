import { afterEach, describe, expect, it } from 'vitest'
import {
  closedApproval,
  type WorkerApprovalOutcome,
  type WorkerApprovalPayload
} from '../../../../shared/orchestration/approvals/worker-approval-payload'
import { OrchestrationDb } from '../db/orchestration-db'
import {
  approvalReportId,
  type ApprovalReportKind
} from '../workers/approvals/worker-approval-report'
import { readCrewApprovals } from './crew-query'

const BASE = Date.UTC(2026, 11, 1)
const DAY = 86_400_000
const at = (ms: number) => new Date(ms).toISOString()
const APPROVALS = 300
// Each approval's first report lands a minute after the previous one's; its own reports a second apart.
const askedAt = (i: number) => at(BASE + i * 60_000)
const reportAt = (i: number, k: number) => at(BASE + i * 60_000 + k * 1_000)
const dispatchOf = (i: number) =>
  i % 10 === 0
    ? 'ctx_live'
    : i % 10 === 5
      ? 'ctx_gone'
      : ['ctx_done', 'ctx_failed', 'rd_live', 'rd_done'][(i % 5) - 1]!

function openApproval(i: number): WorkerApprovalPayload {
  const dispatchId = dispatchOf(i)
  return {
    v: 1,
    approvalId: `apr_${i}`,
    state: 'open',
    worker: { handle: 'worker_1', dispatchId, taskId: `task_${dispatchId}` },
    summary: { title: 'Run command', detail: null, reason: null },
    allowedActions: ['allow', 'deny']
  }
}

/** Local and remote Dispatches in every end state, approvals over them with one to three reports
 *  each, and newer mail the read must skip. */
function seed(db: OrchestrationDb): string {
  const run = db.createRun({
    objective: 'approvals',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const mailbox = `run:${run.id}`
  db.db.exec(`BEGIN;
    INSERT INTO dispatch_contexts (id, run_id, task_id, status, created_at, completed_at) VALUES
      ('ctx_live', '${run.id}', 'task_live', 'dispatched', '${at(BASE)}', NULL),
      ('ctx_done', '${run.id}', 'task_done', 'completed', '${at(BASE)}', '${at(BASE + DAY)}'),
      ('ctx_failed', '${run.id}', 'task_failed', 'failed', '${at(BASE)}', '${at(BASE + 2 * DAY)}');
    INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, environment_id, task_id, status,
        worker_state, task_settled_here, updated_at) VALUES
      ('rd_live', 'conv_live', '${run.id}', 'server', 'task_r_live', 'dispatched', 'running', 0, '${at(BASE + 3 * DAY)}'),
      ('rd_done', 'conv_done', '${run.id}', 'server', 'task_r_done', 'dispatched', 'succeeded', 0, '${at(BASE + 4 * DAY)}');
    INSERT INTO remote_run_links (conversation_id, run_id, environment_id, peer_fingerprint, home_fingerprint, state)
      VALUES ('conv_live', '${run.id}', 'server', 'peer', 'home', 'open'),
             ('conv_done', '${run.id}', 'server', 'peer', 'home', 'closed');
    COMMIT`)
  const insert = db.db.prepare(
    `INSERT INTO messages (id, run_id, from_handle, to_handle, subject, body, type, payload, created_at)
     VALUES (?, ?, 'worker_1', ?, 'Worker is waiting for permission', '', 'escalation', ?, ?)`
  )
  const stop = (id: string, to: string, payload: string, createdAt: string) =>
    insert.run(id, run.id, to, payload, createdAt)
  const closeOf = (i: number): WorkerApprovalOutcome =>
    i % 12 === 1
      ? { by: 'person', decision: 'allow', reason: null, reasonDelivered: false }
      : { by: 'coordinator', decision: 'deny', reason: null, reasonDelivered: false }
  db.db.exec('BEGIN')
  for (let i = 0; i < APPROVALS; i += 1) {
    const open = openApproval(i)
    const reports: ApprovalReportKind[] =
      i % 12 === 0 ? ['open'] : i % 12 === 1 ? ['open', 'closed'] : ['open', 'refined', 'closed']
    reports.forEach((kind, k) => {
      stop(
        approvalReportId(open.worker.dispatchId, open.approvalId, kind),
        mailbox,
        JSON.stringify({ approval: kind === 'closed' ? closedApproval(open, closeOf(i)) : open }),
        reportAt(i, k)
      )
    })
  }
  db.db.exec('COMMIT')
  // Newer than every report: plain mail and another mailbox's stop report must not replace apr_0's.
  const later = at(BASE + APPROVALS * 60_000)
  stop('mail_with_approval', mailbox, JSON.stringify({ approval: openApproval(0) }), later)
  stop(
    'msg_stop_other_mailbox',
    'run:someone_else',
    JSON.stringify({ approval: openApproval(0) }),
    later
  )
  return mailbox
}

describe('readCrewApprovals newest report per approval', () => {
  const dbs: OrchestrationDb[] = []
  afterEach(() => dbs.splice(0).forEach((db) => db.close()))

  it('keeps open approvals on live Dispatches ahead of the newest closed ones within the bound', () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    const shown = readCrewApprovals(db, [seed(db)])

    // Ten still open on a live Dispatch, oldest first, then the ninety newest closed.
    const entry = (i: number) => shown.find(({ approval }) => approval.approvalId === `apr_${i}`)
    expect(shown).toHaveLength(100)
    expect(shown.filter(({ approval }) => approval.state === 'open')).toHaveLength(10)
    expect(shown[0]).toMatchObject({
      approval: { approvalId: 'apr_0', state: 'open', worker: { dispatchId: 'ctx_live' } },
      at: reportAt(0, 0),
      askedAt: askedAt(0)
    })
    expect(entry(288)).toMatchObject({
      approval: { state: 'open', worker: { dispatchId: 'rd_live' } },
      at: reportAt(288, 0)
    })
    expect(entry(289)).toMatchObject({
      approval: { state: 'answered', outcome: { by: 'person', decision: 'allow' } },
      at: reportAt(289, 1),
      askedAt: askedAt(289)
    })
    // Newest of three: the close, after the refinement.
    expect(entry(287)).toMatchObject({
      approval: { state: 'answered', outcome: { by: 'coordinator', decision: 'deny' } },
      at: reportAt(287, 2),
      askedAt: askedAt(287)
    })
    // Open when its Dispatch completed: closed as the worker ending, at that completion.
    expect(entry(276)).toMatchObject({
      approval: {
        state: 'answered',
        allowedActions: [],
        outcome: { by: 'worker-ended', decision: null, reason: null, reasonDelivered: false }
      },
      at: at(BASE + DAY),
      askedAt: askedAt(276)
    })
  })
})
