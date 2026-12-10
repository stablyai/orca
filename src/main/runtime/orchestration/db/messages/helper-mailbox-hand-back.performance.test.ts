// Guards #54423: failure settlement hands back helper mail without scanning Run-wide mail or questions.
import { afterEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import {
  COMMITTED_HAND_BACK_TYPES_SQL,
  HELPER_MAIL_HAND_BACK_SQL,
  committedHandBackTypes,
  handHelperMailToRun
} from './helper-mailbox-hand-back'

let db: OrchestrationDb | undefined
afterEach(() => {
  db?.close()
  db = undefined
})

function seed() {
  db = new OrchestrationDb(':memory:')
  const run = db.createRun({ objective: 'p', coordinatorHandle: 'c', coordinatorPaneKey: null })
  const task = db.createTask({ spec: 'w', runId: run.id })
  const dispatch = db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: 'w',
    creator: { kind: 'system' },
    maxDepth: 4
  })
  db.db.exec(`WITH RECURSIVE r(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM r WHERE i < 1000)
    INSERT INTO messages(id, from_handle, to_handle, subject, body, type, run_id)
    SELECT 'm' || i, 'c', 'dispatch:other_' || (i % 10), 'm' || i, '', 'status', '${run.id}' FROM r`)
  return { db, run, dispatch }
}

it('skips mailbox reads without helpers and uses mailbox/question-id indexes with helpers', () => {
  const { db: d, run, dispatch } = seed()
  const prepare = vi.spyOn(d.db, 'prepare')
  handHelperMailToRun(d, dispatch.id)
  expect(prepare.mock.calls.filter(([s]) => /FROM messages/.test(String(s)))).toHaveLength(0)
  const plan = () =>
    d.db
      .prepare(`EXPLAIN QUERY PLAN ${HELPER_MAIL_HAND_BACK_SQL}`)
      .all(run.id, `dispatch:${dispatch.id}`)
      .map((r) => String(r.detail ?? ''))
  const before = plan()
  expect(before.some((s) => /SEARCH messages USING INDEX \w+ \(to_handle=\?/.test(s))).toBe(true)
  expect(before.some((s) => /SEARCH q USING (COVERING )?INDEX \w+ \(message_id=\?\)/.test(s))).toBe(
    true
  )
  expect(before.some((s) => /run_id=\?/.test(s))).toBe(false)
  d.db.exec(`WITH RECURSIVE r(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM r WHERE i < 1000)
    INSERT INTO question_threads (message_id, run_id, dispatch_id, asker_handle, status)
    SELECT 'msg_q_' || i, '${run.id}', '${dispatch.id}', 'h', 'answered' FROM r`)
  expect(plan()).toEqual(before)
})

it.each([1_000, 10_000])('looks up only transferred ids with %i unread Run messages', (count) => {
  const { db: d, run } = seed()
  const mailbox = `run:${run.id}`
  const msg = d.insertMessage({
    from: 'h',
    to: mailbox,
    subject: 'Done',
    body: '',
    type: 'worker_done',
    runId: run.id
  })
  d.db.exec(`WITH RECURSIVE r(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM r WHERE i < ${count})
    INSERT INTO messages(id, from_handle, to_handle, subject, body, type, run_id)
    SELECT 'u_' || i, 'o', '${mailbox}', 'U', '', 'status', '${run.id}' FROM r`)
  const plan = d.db
    .prepare(`EXPLAIN QUERY PLAN ${COMMITTED_HAND_BACK_TYPES_SQL}`)
    .all(JSON.stringify([msg.id]), mailbox)
    .map((r) => String(r.detail))
  expect(plan).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/SEARCH m USING INDEX \w+ \(id=\?\)/),
      expect.stringMatching(/SEARCH q USING (COVERING )?INDEX \w+ \(message_id=\?\)/)
    ])
  )
  expect(
    committedHandBackTypes(d, { mailbox, messageIds: [msg.id], types: ['worker_done'] })
  ).toEqual(['worker_done'])
})
