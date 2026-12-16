import { expect, it, vi } from 'vitest'
import { BACKGROUND_WAKE_SENDER } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import { OrchestrationDb } from '../../db/orchestration-db'
import { writeWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { mintStructuredWorkerHandle } from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import { lastReportWasSameFailure } from './chat-request-error-read'
import { presenceReportId } from './worker-turn-stop-report'

it.each([750, 7_500])(
  'checks a receipt and dispatch-local mail behind %i old messages per sender',
  (historySize) => {
    const db = new OrchestrationDb(':memory:')
    try {
      const run = db.createRun({
        objective: 'review',
        coordinatorHandle: 'coord',
        coordinatorPaneKey: null
      })
      const task = db.createTask({ spec: 'review diff', runId: run.id })
      const { dispatch } = db.createStartingWorkerDispatch({
        creator: { kind: 'system' },
        maxDepth: 10,
        taskId: task.id,
        startOptions: {}
      })
      const from = mintStructuredWorkerHandle()
      const coordinator = dispatchReportMailbox(db, dispatch)
      const mailbox = `dispatch:${dispatch.id}`
      const reportId = presenceReportId(dispatch.id, 1)
      const workerMail = { from, to: coordinator, runId: run.id, senderDispatchId: dispatch.id }
      const noise = db.db
        .prepare(`INSERT INTO messages (id, run_id, from_handle, to_handle, subject)
      VALUES (?, ?, ?, ?, 'Old mail')`)
      db.db.exec('BEGIN')
      for (let i = 0; i < historySize; i++) {
        noise.run(`old-worker-${i}`, run.id, from, coordinator)
        noise.run(`old-other-${i}`, run.id, 'other-worker', coordinator)
      }
      db.db.exec('COMMIT')
      const report = db.insertMessage({
        ...workerMail,
        id: reportId,
        subject: 'Quota stopped this turn',
        type: 'escalation',
        payload: JSON.stringify({
          dispatchId: dispatch.id,
          sessionId: 'chat',
          requestId: 'first',
          failureKind: 'usageLimitReached'
        })
      })
      writeWorkerPresence(db, dispatch.id, {
        presence: 'working',
        generation: 4,
        fence: 'turn:4:seq:4',
        report: null,
        reportedGeneration: 1,
        reportedMailCount: null
      })
      for (let i = 0; i < 20; i++) {
        db.insertMessage({
          from: BACKGROUND_WAKE_SENDER,
          to: mailbox,
          runId: run.id,
          subject: 'Wake'
        })
      }
      db.insertMessage({
        ...workerMail,
        id: 'msg_stop_stall_fixture',
        subject: 'Stall reminder',
        type: 'escalation',
        payload: JSON.stringify({ stalledSince: 'fixture' })
      })
      const suppressed = () =>
        lastReportWasSameFailure(db, dispatch, from, 'usageLimitReached', {
          sessionId: 'chat',
          ids: ['second', 'first']
        })
      const prepare = db.db.prepare.bind(db.db)
      const statements: string[] = []
      let visited = 0
      db.db.function('count_candidate', () => ++visited)
      const spy = vi.spyOn(db.db, 'prepare').mockImplementation((sql) => {
        if (!/FROM (messages|worker_presence|dispatch_contexts)\b/.test(sql)) {
          return prepare(sql)
        }
        statements.push(sql)
        return prepare(
          sql.includes('sequence > ?')
            ? sql.replace('AND from_handle <> ?', 'AND count_candidate() AND from_handle <> ?')
            : sql.replace('SELECT ', 'SELECT count_candidate() AS visit, ')
        )
      })
      try {
        expect(suppressed()).toBe(true)
      } finally {
        spy.mockRestore()
      }
      expect(statements).toHaveLength(4)
      const plans = [
        prepare(`EXPLAIN QUERY PLAN ${statements[0]}`).all(dispatch.id),
        prepare(`EXPLAIN QUERY PLAN ${statements[1]}`).all(reportId),
        prepare(`EXPLAIN QUERY PLAN ${statements[2]}`).all(dispatch.id),
        prepare(`EXPLAIN QUERY PLAN ${statements[3]}`).all(
          mailbox,
          report.sequence,
          BACKGROUND_WAKE_SENDER
        )
      ]
      expect(plans.map((plan) => plan.map(({ detail }) => detail).join(' '))).toEqual([
        expect.stringMatching(/SEARCH worker_presence USING INDEX .* \(dispatch_id=\?\)/),
        expect.stringMatching(/SEARCH messages USING INDEX idx_messages_id \(id=\?\)/),
        expect.stringMatching(/SEARCH dispatch_contexts USING INDEX .* \(id=\?\)/),
        expect.stringMatching(
          /SEARCH messages USING INDEX idx_messages_to_handle_sequence \(to_handle=\? AND sequence>\?\)/
        )
      ])
      expect(visited).toBe(23)

      const newer = db.insertMessage({ ...workerMail, subject: 'Worker replied' })
      db.db
        .prepare("UPDATE messages SET created_at = datetime(?, '-1 minute') WHERE id = ?")
        .run(report.created_at, newer.id)
      expect(newer.sequence).toBeGreaterThan(report.sequence)
      expect(suppressed()).toBe(false)
    } finally {
      db.close()
    }
  }
)
