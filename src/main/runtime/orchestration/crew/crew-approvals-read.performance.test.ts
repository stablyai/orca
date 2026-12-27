// #83725: a coordinator's approvals were found by opening every message in its mailbox, on the main
// thread, so nothing else ran until the whole history of a long chat had been read.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WorkerApprovalPayload } from '../../../../shared/orchestration/approvals/worker-approval-payload'
import { OrchestrationDb } from '../db/orchestration-db'
import { approvalReportId } from '../workers/approvals/worker-approval-report'
import { readCrewApprovals } from './crew-query'

let db: OrchestrationDb

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})

afterEach(() => {
  vi.restoreAllMocks()
  db.close()
})

const APPROVAL: WorkerApprovalPayload = {
  v: 1,
  approvalId: 'apr_1',
  state: 'open',
  worker: { handle: 'worker_1', dispatchId: 'ctx_1', taskId: 'task_1' },
  summary: { title: 'Run command', detail: null, reason: null },
  allowedActions: ['allow', 'deny']
}

// One plan holds both walks: by message when reports outnumber the mail, else by report.
const STEPS = [
  'SEARCH messages USING COVERING INDEX idx_messages_to_handle_sequence (to_handle=?)',
  'SEARCH messages USING INDEX idx_messages_stop_reports_type_seq (type=? AND sequence>?)',
  'SEARCH messages USING COVERING INDEX idx_messages_to_handle_sequence (to_handle=?)',
  expect.stringMatching(
    /^SEARCH messages USING INDEX idx_messages_stop_reports_type_seq \(type=\? AND sequence=\?/
  ),
  expect.stringMatching(
    /^SEARCH messages EXISTS USING .*idx_messages_stop_reports_type_seq \(type=\?\)/
  ),
  'SEARCH messages USING INDEX idx_messages_to_handle_sequence (to_handle=?)',
  'SEARCH messages USING INDEX idx_messages_stop_reports_type_seq (type=? AND sequence>?)'
]

it.each([
  { name: 'fewer reports than mail', otherReports: 0 },
  { name: "other chats' reports outnumber the mail", otherReports: 20 }
])('finds approvals by index, without opening the other mail: $name', ({ otherReports }) => {
  const run = db.runs.createRun({
    objective: 'o',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const mailbox = `run:${run.id}`
  const insert = db.db.prepare(
    `INSERT INTO messages (id, run_id, from_handle, to_handle, subject, body, type, payload)
     VALUES (?, ?, 'worker_1', ?, 's', '', 'escalation', ?)`
  )
  const payload = JSON.stringify({ approval: APPROVAL })
  insert.run(approvalReportId('ctx_1', 'apr_1', 'open'), run.id, mailbox, payload)
  // A worker's own mail may carry the same payload; only Orca's stop reports count.
  insert.run('msg_from_worker', run.id, mailbox, payload)
  for (let index = 0; index < otherReports; index++) {
    insert.run(`msg_stop_other_${index}`, run.id, 'run:other', payload)
  }

  const prepare = db.db.prepare.bind(db.db)
  const statements: string[] = []
  vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
    statements.push(sql)
    return prepare(sql)
  })
  expect(readCrewApprovals(db, [mailbox]).map(({ approval }) => approval)).toEqual([APPROVAL])

  const plan = prepare(`EXPLAIN QUERY PLAN ${statements.at(-1)}`)
    .all('[]')
    .map((row) => String(row.detail))
  // Only a message in both indexes is opened.
  expect(plan.filter((step) => /^(SCAN|SEARCH) messages\b/.test(step))).toEqual(STEPS)
})
