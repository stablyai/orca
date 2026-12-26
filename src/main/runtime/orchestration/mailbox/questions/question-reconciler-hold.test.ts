import { afterEach, expect, it } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { handOverCoordinatorChatRuns } from '../../db/runs/run-coordinator-handover'
import { startRestingQuestionReconciler } from './question-reconciler.test-fixture'

const OLD = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c1a01')
const NEW = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c1a02')

let db: OrchestrationDb

afterEach(() => db.close())

function createQuestion() {
  db = new OrchestrationDb(':memory:')
  const run = db.runs.createRun({
    objective: 'Handover questions',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: OLD
  })
  const task = db.tasks.createTask({ runId: run.id, spec: 'work' })
  const dispatch = createRootDispatch(db, task.id, 'term_worker')
  const created = db.questions.createQuestion({
    runId: run.id,
    dispatchId: dispatch.id,
    askerHandle: 'term_worker',
    question: 'Ship?'
  })
  return created
}

const questionState = (messageId: string) =>
  db.db
    .prepare('SELECT taken_by, awaiting, status, told FROM question_threads WHERE message_id = ?')
    .get(messageId)

it('holds a closing Home Chat question through replacement and decides it after release', async () => {
  const { message, question } = createQuestion()
  const notices: string[] = []
  let oldRunning = true
  const { reconciler, stop } = startRestingQuestionReconciler(
    db,
    async (taker) => (notice) => {
      notices.push(`${taker}:${notice.messageId}`)
      db.db
        .prepare('UPDATE question_threads SET told = ? WHERE message_id = ?')
        .run('unanswered', notice.messageId)
      return 'told'
    },
    { chatRunning: async (sessionId) => (sessionId === OLD ? oldRunning : false) }
  )
  try {
    db.inbox.markAsReadAndDelivered([message.id], { kind: 'session', sessionId: OLD })
    await reconciler.settled()
    expect(questionState(question.message_id)).toMatchObject({
      taken_by: `session:${OLD}`,
      awaiting: 1,
      told: null
    })

    const release = reconciler.holdChat(OLD)
    oldRunning = false
    reconciler.chatObserved(OLD, false)
    await reconciler.settled()
    expect(notices).toEqual([])
    expect(questionState(question.message_id)).toMatchObject({
      awaiting: 1,
      told: null
    })

    release()
    await reconciler.settled()
    expect(notices).toEqual([`session:${OLD}:${question.message_id}`])
    expect(questionState(question.message_id)).toMatchObject({
      awaiting: null,
      told: 'unanswered'
    })
  } finally {
    stop()
  }
})

it('hands an open question to the replacement Home and notices only after the new Home stops', async () => {
  const { message, question } = createQuestion()
  const notices: string[] = []
  let oldRunning = true
  let newRunning = true
  const { reconciler, stop } = startRestingQuestionReconciler(
    db,
    async (taker) => (notice) => {
      notices.push(`${taker}:${notice.messageId}`)
      db.db
        .prepare('UPDATE question_threads SET told = ? WHERE message_id = ?')
        .run('unanswered', notice.messageId)
      return 'told'
    },
    {
      chatRunning: async (sessionId) =>
        sessionId === OLD ? oldRunning : sessionId === NEW ? newRunning : false
    }
  )
  try {
    db.inbox.markAsReadAndDelivered([message.id], { kind: 'session', sessionId: OLD })
    await reconciler.settled()
    const release = reconciler.holdChat(OLD)
    oldRunning = false
    reconciler.chatObserved(OLD, false)
    await reconciler.settled()

    expect(handOverCoordinatorChatRuns(db, OLD, NEW, true)).toBe(true)
    expect(questionState(question.message_id)).toMatchObject({
      taken_by: null,
      awaiting: null,
      told: null
    })
    expect(db.inbox.getMessageById(message.id)).toMatchObject({ read: 0, delivered_at: null })
    release()
    await reconciler.settled()
    expect(notices).toEqual([])

    db.inbox.markAsReadAndDelivered([message.id], { kind: 'session', sessionId: NEW })
    await reconciler.settled()
    expect(questionState(question.message_id)).toMatchObject({
      taken_by: `session:${NEW}`,
      awaiting: 1,
      told: null
    })
    expect(notices).toEqual([])

    newRunning = false
    reconciler.chatObserved(NEW, false)
    await reconciler.settled()
    expect(notices).toEqual([`session:${NEW}:${question.message_id}`])
    expect(questionState(question.message_id)).toMatchObject({
      awaiting: null,
      told: 'unanswered'
    })
  } finally {
    stop()
  }
})
