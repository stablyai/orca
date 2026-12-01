// Guards #54423: a worker's failed attempt now settles through this hand-back, which walked the whole Run's
// message history for every settlement, even of a Dispatch that never started a helper.
import { afterEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { HELPER_MAIL_HAND_BACK_SQL, handHelperMailToRun } from './helper-mailbox-hand-back'

let db: OrchestrationDb | undefined
afterEach(() => {
  db?.close()
  db = undefined
})

function seed() {
  const database = new OrchestrationDb(':memory:')
  db = database
  const run = database.createRun({
    objective: 'perf',
    coordinatorHandle: 'coord',
    coordinatorPaneKey: null
  })
  const task = database.createTask({ spec: 'work', runId: run.id })
  const dispatch = database.createDispatchContext({
    taskId: task.id,
    assigneeHandle: 'term_worker',
    creator: { kind: 'system' },
    maxDepth: 4
  })
  for (let i = 0; i < 1_000; i += 1) {
    database.insertMessage({
      from: 'coord',
      to: `dispatch:other_${i % 10}`,
      subject: `m${i}`,
      body: '',
      type: 'status',
      runId: run.id
    })
  }
  return { database, run, dispatch }
}

it('reads no mail when settling a Dispatch that never started a helper', () => {
  const { database, dispatch } = seed()
  const prepare = vi.spyOn(database.db, 'prepare')
  handHelperMailToRun(database, dispatch.id)
  expect(prepare.mock.calls.filter(([sql]) => /FROM messages/.test(String(sql)))).toHaveLength(0)
})

it("reads a helper creator's mail through its mailbox index and each question by its id, not the Run's history", () => {
  const { database, run, dispatch } = seed()
  const plan = () =>
    database.db
      .prepare(`EXPLAIN QUERY PLAN ${HELPER_MAIL_HAND_BACK_SQL}`)
      .all(run.id, `dispatch:${dispatch.id}`)
      .map((row) => String(row.detail ?? ''))
  const before = plan()
  expect(
    before.some((detail) => /SEARCH messages USING INDEX \w+ \(to_handle=\?/.test(detail))
  ).toBe(true)
  expect(
    before.some((detail) => /SEARCH q USING (COVERING )?INDEX \w+ \(message_id=\?\)/.test(detail))
  ).toBe(true)
  expect(before.some((detail) => /run_id=\?/.test(detail))).toBe(false)
  // Ten times the Run's question history reads the same way.
  for (let i = 0; i < 1_000; i += 1) {
    database.db
      .prepare(
        `INSERT INTO question_threads (message_id, run_id, dispatch_id, asker_handle, status)
         VALUES (?, ?, ?, 'term_helper', 'answered')`
      )
      .run(`msg_q_${i}`, run.id, dispatch.id)
  }
  expect(plan()).toEqual(before)
})
