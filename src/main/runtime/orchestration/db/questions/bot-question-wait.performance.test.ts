// A worker's turn stop checks its open bot questions from the open set, never its sent history.
import { afterEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'

let db: OrchestrationDb | undefined
afterEach(() => {
  db?.close()
  db = undefined
})

function seedWorker() {
  db = new OrchestrationDb(':memory:')
  const run = db.createRun({ objective: 'p', coordinatorHandle: 'c', coordinatorPaneKey: null })
  const task = db.createTask({ spec: 'w', runId: run.id })
  const dispatch = db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: 'w',
    creator: { kind: 'system' },
    maxDepth: 4
  })
  const admitted = db.admitBotRequest({
    rootKey: 'r',
    fromBotId: null,
    toBotId: 'docs',
    purpose: 'question',
    depth: 1,
    record: '{}',
    message: {
      from: 'w',
      to: 'orca_session_id:docs',
      subject: 'q',
      type: 'question',
      senderDispatchId: dispatch.id
    }
  })
  return { db, dispatch, question: admitted.kind === 'sent' ? admitted.message.id : '' }
}

function waitPlan(d: OrchestrationDb, dispatchId: string): string[] {
  const prepare = vi.spyOn(d.db, 'prepare')
  d.awaitsAnswerToLatestQuestion(dispatchId)
  const sql = String(prepare.mock.calls.at(-1)?.[0])
  prepare.mockRestore()
  return d.db
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all(dispatchId, dispatchId, dispatchId)
    .map((row) => String(row.detail ?? ''))
}

it('reads open bot questions before the Dispatch provenance', () => {
  const { db: d, dispatch, question } = seedWorker()
  expect(d.awaitsAnswerToLatestQuestion(dispatch.id)).toBe(true)
  const plan = waitPlan(d, dispatch.id)
  const openScan = plan.findIndex((line) => /^SCAN o\b/.test(line))
  const provenanceLookup = plan.findIndex((line) =>
    line.startsWith(
      'SEARCH p USING INDEX sqlite_autoindex_message_dispatch_provenance_1 (message_id=?)'
    )
  )
  expect(openScan).toBeGreaterThanOrEqual(0)
  expect(provenanceLookup).toBeGreaterThan(openScan)
  expect(plan.some((line) => /^SEARCH p .*dispatch_id=\?/.test(line))).toBe(false)

  d.recordBotAnswer(question)
  expect(d.awaitsAnswerToLatestQuestion(dispatch.id)).toBe(false)
})
