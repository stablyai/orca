import { afterEach, beforeEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { readInboxReply } from '../messages/inbox-reply-read'

let db: OrchestrationDb
let runId: string

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
  runId = db.createRun({ objective: 'o', coordinatorHandle: 'term_c', coordinatorPaneKey: null }).id
})
afterEach(() => db.close())

function worker(run: string): string {
  const task = db.createTask({ spec: 'w', runId: run })
  const { id } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: task.id,
    startOptions: {}
  }).dispatch
  db.markWorkerDispatchReady(id)
  return id
}

function ask(run: string, dispatchId: string, question: string): string {
  return db.createQuestion({ runId: run, dispatchId, askerHandle: 'term_w', question }).message.id
}

/** As a paired computer's worker's ask is stored here: mail plus its own row, and no thread. */
function askFromPairedComputer(question: string, workerState: string | null): string {
  const { id } = db.insertMessage({
    from: 'worker',
    to: `run:${runId}`,
    subject: 'Question',
    body: question,
    type: 'question',
    runId
  })
  db.db
    .prepare(
      `INSERT INTO remote_owned_questions
         (message_id, conversation_id, run_id, environment_id, dispatch_id) VALUES (?, 'c', ?, 'e', ?)`
    )
    .run(id, runId, question)
  db.db
    .prepare(
      `INSERT INTO remote_dispatches
         (dispatch_id, conversation_id, run_id, environment_id, task_id, status, worker_state)
       VALUES (?, 'c', ?, 'e', 't', 'dispatched', ?)`
    )
    .run(question, runId, workerState)
  return id
}

it('still lists a question a check marked read, and not an answered or closed one', () => {
  const active = worker(runId)
  const settled = worker(runId)
  const acked = ask(runId, active, 'acked')
  const answered = ask(runId, active, 'answered')
  ask(runId, settled, 'closed')
  const remote = askFromPairedComputer('remote', 'running')
  askFromPairedComputer('remote settled', 'succeeded')
  const otherRun = db.createRun({
    objective: 'other',
    coordinatorHandle: 'term_o',
    coordinatorPaneKey: null
  }).id
  const other = ask(otherRun, worker(otherRun), 'other run')
  db.markAsRead([acked], { kind: 'terminal', handle: 'term_c' })
  db.db.prepare("UPDATE question_threads SET told = 'unanswered' WHERE message_id = ?").run(acked)
  db.answerQuestion({ messageId: answered, runId, body: 'yes', consumerGeneration: 1 })
  db.closeQuestionsForDispatch(settled)
  for (let index = 0; index < 5; index += 1) {
    db.insertMessage({ from: 'term_w', to: `run:${runId}`, subject: `newer ${index}`, runId })
  }

  const pending = (args: { runId?: string; limit: number }) =>
    readInboxReply(db, { ...args, pendingQuestions: true }).messages.map(({ id }) => id)
  expect(pending({ runId, limit: 2 })).toEqual([remote, acked])
  expect(pending({ limit: -1 })).toEqual([other, remote, acked])

  const states = readInboxReply(db, { runId, limit: -1 }).messages.flatMap((message) =>
    message.type === 'question'
      ? [[message.body, message.question_status, message.question_told]]
      : []
  )
  expect(states).toEqual([
    ['remote settled', 'closed', null],
    ['remote', 'pending', null],
    ['closed', 'closed', null],
    ['answered', 'answered', null],
    ['acked', 'pending', 'unanswered']
  ])
})
