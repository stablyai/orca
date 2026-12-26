import { afterEach, describe, expect, it } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../orchestration-db'
import { dispatchReportMailbox } from '../../workers/reports/dispatch-report-mailbox'
import { createRootDispatch } from '../root-dispatch-test-fixture'
import { getRemoteOwnedQuestion } from '../remote-owned/remote-dispatch-records'
import { currentRunCoordinatorOrcaSessionId } from './run-coordinator-orca-session'
import { handOverCoordinatorChatRuns } from './run-coordinator-handover'

const CLOSED = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a01')
const HOME = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a02')
const party = (orcaSessionId: typeof HOME) => ({
  orcaSessionId,
  paneKey: null,
  terminalHandle: null
})

let db: OrchestrationDb
afterEach(() => db.close())

describe('handing a closed chat’s Runs over', () => {
  it('sends its workers’ reports, already pointed or still to come, to the chat that reads now', () => {
    db = new OrchestrationDb(':memory:')
    const own = db.runs.createRun({
      objective: 'home work',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: HOME
    })
    const room = db.runs.createRun({
      objective: 'room work',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: CLOSED
    })
    const task = db.tasks.createTask({ runId: room.id, spec: 'work' })
    const dispatch = db.dispatches.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_worker',
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    // A report the closed chat was pointed at but never read.
    const pointed = db.messages.insertMessage({
      runId: room.id,
      from: 'term_worker',
      to: dispatchReportMailbox(db, dispatch),
      subject: 'done',
      type: 'worker_done'
    })
    db.db.prepare("UPDATE messages SET delivered_at = datetime('now') WHERE id = ?").run(pointed.id)

    expect(handOverCoordinatorChatRuns(db, CLOSED, HOME)).toBe(true)

    expect(db.runs.runsBoundToCoordinator(party(CLOSED))).toEqual([])
    expect(
      db.runs
        .runsBoundToCoordinator(party(HOME))
        .map((run) => run.id)
        .toSorted()
    ).toEqual([own.id, room.id].toSorted())
    expect(currentRunCoordinatorOrcaSessionId(db.runs.getRun(room.id)!)).toBe(HOME)
    expect(dispatchReportMailbox(db, dispatch)).toBe(`run:${room.id}`)
    expect(db.inbox.getMessageById(pointed.id)).toMatchObject({ read: 0, delivered_at: null })
    expect(handOverCoordinatorChatRuns(db, CLOSED, HOME)).toBe(false)
  })

  it('reopens open local and remote worker questions from moved Runs for the new coordinator', () => {
    db = new OrchestrationDb(':memory:')
    const room = db.runs.createRun({
      objective: 'room work',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: CLOSED
    })
    const task = db.tasks.createTask({ runId: room.id, spec: 'work' })
    const dispatch = createRootDispatch(db, task.id, 'term_worker')
    const local = db.questions.createQuestion({
      runId: room.id,
      dispatchId: dispatch.id,
      askerHandle: 'term_worker',
      question: 'Local question?'
    })
    const localState = () =>
      db.db
        .prepare(
          `SELECT taken_by, awaiting, status, told FROM question_threads WHERE message_id = ?`
        )
        .get(local.question.message_id)
    const remoteMessage = db.messages.insertMessage({
      runId: room.id,
      from: 'term_remote',
      to: `run:${room.id}`,
      subject: 'Question',
      type: 'question'
    })
    db.db
      .prepare(
        `INSERT INTO remote_owned_questions
           (message_id, conversation_id, run_id, environment_id, dispatch_id)
         VALUES (?, 'peerconv_test', ?, 'env_test', 'ctx_remote')`
      )
      .run(remoteMessage.id, room.id)

    db.inbox.markAsReadAndDelivered([local.message.id, remoteMessage.id], {
      kind: 'session',
      sessionId: CLOSED
    })
    expect(localState()).toMatchObject({
      taken_by: `session:${CLOSED}`,
      awaiting: 1
    })
    expect(getRemoteOwnedQuestion(db, remoteMessage.id)).toMatchObject({
      taken_by: `session:${CLOSED}`,
      awaiting: 1
    })

    expect(handOverCoordinatorChatRuns(db, CLOSED, HOME, true)).toBe(true)

    for (const id of [local.message.id, remoteMessage.id]) {
      expect(db.inbox.getMessageById(id)).toMatchObject({ read: 0, delivered_at: null })
    }
    expect(localState()).toMatchObject({
      status: 'pending',
      taken_by: null,
      awaiting: null,
      told: null
    })
    expect(getRemoteOwnedQuestion(db, remoteMessage.id)).toMatchObject({
      ended: null,
      taken_by: null,
      awaiting: null
    })

    db.inbox.markAsReadAndDelivered([local.message.id, remoteMessage.id], {
      kind: 'session',
      sessionId: HOME
    })
    expect(localState()).toMatchObject({
      taken_by: `session:${HOME}`,
      awaiting: 1
    })
    expect(getRemoteOwnedQuestion(db, remoteMessage.id)).toMatchObject({
      taken_by: `session:${HOME}`,
      awaiting: 1
    })
  })
})
