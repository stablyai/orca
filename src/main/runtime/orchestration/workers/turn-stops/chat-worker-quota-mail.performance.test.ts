import { expect, it, vi } from 'vitest'
import { BACKGROUND_WAKE_SENDER } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import { OrchestrationDb } from '../../db/orchestration-db'
import { writeWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import { lastReportWasSameFailure } from './chat-request-error-read'
import { presenceReportId } from './worker-turn-stop-report'

it('seeks to the quota report and bounded worker mail as coordinator history grows tenfold', () => {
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
    const from = 'worker'
    const coordinator = dispatchReportMailbox(db, dispatch)
    const mailbox = `dispatch:${dispatch.id}`
    const reportId = presenceReportId(dispatch.id, 1)
    const report = db.insertMessage({
      id: reportId,
      from,
      to: coordinator,
      runId: run.id,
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
      presence: 'resting',
      generation: 3,
      fence: 'request:chat:turn:second',
      report: null,
      reportedGeneration: 1,
      reportedMailCount: null
    })
    db.insertMessage({
      from: BACKGROUND_WAKE_SENDER,
      to: mailbox,
      runId: run.id,
      subject: 'Wake',
      type: 'status'
    })
    const noise = db.db.prepare(`INSERT INTO messages (id, run_id, from_handle, to_handle, subject)
      VALUES (?, ?, 'other-worker', ?, 'Unrelated')`)
    const prepare = db.db.prepare.bind(db.db)
    let rows = 0
    db.db.function('count_candidate', () => ++rows)

    const measure = () => {
      const statements: string[] = []
      rows = 0
      const spy = vi.spyOn(db.db, 'prepare').mockImplementation((sql) => {
        if (/^SELECT .+ FROM messages\b/s.test(sql.trim())) {
          statements.push(sql)
          if (sql.includes('INDEXED BY')) {
            return prepare(
              sql.replace('AND sequence > ?', 'AND count_candidate() AND sequence > ?')
            )
          }
          return prepare(sql.replace('SELECT ', 'SELECT count_candidate() AS visit, '))
        }
        return prepare(sql)
      })
      try {
        expect(
          lastReportWasSameFailure(db, dispatch, from, 'usageLimitReached', {
            sessionId: 'chat',
            ids: ['first']
          })
        ).toBe(true)
      } finally {
        spy.mockRestore()
      }
      expect(statements).toHaveLength(3)
      const plans = [
        prepare(`EXPLAIN QUERY PLAN ${statements[0]}`).all(reportId),
        prepare(`EXPLAIN QUERY PLAN ${statements[1]}`).all(
          mailbox,
          report.sequence,
          BACKGROUND_WAKE_SENDER
        ),
        prepare(`EXPLAIN QUERY PLAN ${statements[2]}`).all(from, report.sequence, coordinator)
      ]
      expect(plans.map((plan) => plan.map(({ detail }) => detail).join(' '))).toEqual([
        expect.stringMatching(/SEARCH messages USING INDEX idx_messages_id \(id=\?\)/),
        expect.stringMatching(
          /SEARCH messages USING (?:COVERING )?INDEX idx_messages_to_handle_sequence \(to_handle=\? AND sequence>\?\)/
        ),
        expect.stringMatching(
          /SEARCH messages USING (?:COVERING )?INDEX idx_messages_crew_from \(from_handle=\?\)/
        )
      ])
      return rows
    }
    const counts: number[] = []
    for (const [start, end] of [
      [0, 750],
      [750, 7500]
    ] as const) {
      db.db.exec('BEGIN')
      for (let i = start; i < end; i++) {
        noise.run(`noise-${i}`, run.id, coordinator)
      }
      db.db.exec('COMMIT')
      counts.push(measure())
    }
    expect(counts).toEqual([3, 3])
    const suppressed = () =>
      lastReportWasSameFailure(db, dispatch, from, 'usageLimitReached', {
        sessionId: 'chat',
        ids: ['first']
      })
    for (let i = 0; i < 19; i++) {
      db.insertMessage({
        from: BACKGROUND_WAKE_SENDER,
        to: mailbox,
        runId: run.id,
        subject: 'Wake'
      })
    }
    expect(suppressed()).toBe(true)
    const newer = db.insertMessage({
      from,
      to: coordinator,
      runId: run.id,
      subject: 'Worker replied'
    })
    db.db
      .prepare("UPDATE messages SET created_at = datetime(?, '-1 minute') WHERE id = ?")
      .run(report.created_at, newer.id)
    expect(newer.sequence).toBeGreaterThan(report.sequence)
    expect(suppressed()).toBe(false)
    db.db.prepare('DELETE FROM messages WHERE id = ?').run(newer.id)
    db.insertMessage({
      from: 'coord',
      to: mailbox,
      runId: run.id,
      subject: 'More work',
      type: 'status'
    })
    expect(
      lastReportWasSameFailure(db, dispatch, from, 'usageLimitReached', {
        sessionId: 'chat',
        ids: ['first']
      })
    ).toBe(false)
  } finally {
    db.close()
  }
})
