import { expect, it } from 'vitest'
import { mintStructuredWorkerHandle } from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { lastReportWasSameFailure } from '../../workers/turn-stops/chat-request-error-read'
import { presenceReportId } from '../../workers/turn-stops/worker-turn-stop-report'
import { OrchestrationDb } from '../orchestration-db'
import { writeWorkerPresence } from '../worker-presence/worker-presence-store'

function quotaWorker(db: OrchestrationDb) {
  const run = db.runs.createRun({
    objective: 'review',
    coordinatorHandle: 'coord',
    coordinatorPaneKey: null
  })
  const task = db.tasks.createTask({ spec: 'review diff', runId: run.id })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: {}
  })
  const from = mintStructuredWorkerHandle()
  const mail = { from, to: `run:${run.id}`, runId: run.id, senderDispatchId: dispatch.id }
  const report = (writer: OrchestrationDb, generation: number, requestId: string) => {
    const sent = writer.messages.insertMessage({
      ...mail,
      id: presenceReportId(dispatch.id, generation),
      subject: 'Quota stopped this turn',
      type: 'escalation',
      payload: JSON.stringify({
        dispatchId: dispatch.id,
        sessionId: 'chat',
        requestId,
        failureKind: 'usageLimitReached'
      })
    })
    writeWorkerPresence(writer, dispatch.id, {
      presence: 'resting',
      generation,
      fence: `request:chat:turn:${requestId}`,
      report: null,
      reportedGeneration: generation,
      reportedMailCount: null
    })
    return sent
  }
  const suppresses = (reader: OrchestrationDb, requestId: string) =>
    lastReportWasSameFailure(reader, dispatch, from, 'usageLimitReached', {
      sessionId: 'chat',
      ids: [requestId]
    })
  return { mail, report, suppresses }
}

it('does not trust a worker-mail cutoff from a rolled-back transaction', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const { mail, report, suppresses } = quotaWorker(db)
    report(db, 1, 'first')
    expect(suppresses(db, 'first')).toBe(true)
    db.db.exec('BEGIN')
    const rolledBack = db.messages.insertMessage({ ...mail, subject: 'Uncommitted reply' })
    db.db.exec('ROLLBACK')
    expect(db.inbox.getMessageById(rolledBack.id)).toBeUndefined()
    expect(suppresses(db, 'first')).toBe(false)
  } finally {
    db.close()
  }
})
