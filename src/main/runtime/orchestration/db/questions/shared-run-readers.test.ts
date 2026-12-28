import { getQuestionTaker } from '../messages/mail-taker'
import { afterEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { createRootDispatch } from '../root-dispatch-test-fixture'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { leaveSharedRun } from '../runs/shared-run-coordinators'
import { dropReaderlessRunQuestions } from './readerless-run-questions'

let db: OrchestrationDb
afterEach(() => db?.close())

it('keeps questions pending while a retired chat still has a pane-bearing shared coordinator', () => {
  db = new OrchestrationDb(':memory:')
  const chat = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a01')
  const run = db.runs.createRun({
    objective: 'shared work',
    shared: true,
    coordinatorHandle: 'term_reader',
    coordinatorPaneKey: 'pane-reader',
    coordinatorOrcaSessionId: chat
  })
  const task = db.tasks.createTask({ runId: run.id, spec: 'ask' })
  const dispatch = createRootDispatch(db, task.id, 'term_worker', 'pane-worker')
  const { message } = db.questions.createQuestion({
    runId: run.id,
    dispatchId: dispatch.id,
    askerHandle: 'term_worker',
    question: 'Which approach?'
  })

  dropReaderlessRunQuestions(db, run.id, [chat])
  expect(db.questions.getQuestionRaw(message.id)?.status).toBe('pending')
  expect(getQuestionTaker(db, message.id)).toBeNull()

  leaveSharedRun(db, run.id, { orcaSessionId: chat, terminalHandle: null, paneKey: null })
  dropReaderlessRunQuestions(db, run.id, [chat])
  expect(getQuestionTaker(db, message.id)).toBe('dropped:no-reader')
})
