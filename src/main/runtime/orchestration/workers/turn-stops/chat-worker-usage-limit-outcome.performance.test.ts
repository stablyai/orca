import { expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { writeWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { reportUsageLimitContinueEnded } from './chat-worker-usage-limit-outcome'

it.each([10, 100])(
  'does one SQLite lookup to disable continues with %d working Dispatches',
  (count) => {
    const db = new OrchestrationDb(':memory:')
    try {
      const run = db.createRun({
        objective: 'verify workers',
        coordinatorHandle: 'term_coord',
        coordinatorPaneKey: null
      })
      for (let i = 0; i < count; i++) {
        const task = db.createTask({ spec: 'stay working', runId: run.id })
        const dispatch = createRootDispatch(db, task.id, `term_worker_${i}`)
        writeWorkerPresence(db, dispatch.id, {
          presence: 'working',
          fence: null,
          generation: 1,
          report: null,
          reportedGeneration: null,
          reportedMailCount: null
        })
      }
      const queries = vi.spyOn(db.db, 'prepare')
      reportUsageLimitContinueEnded(
        { reason: 'disabled' },
        {
          getDb: () => db,
          isWaitingForMail: () => false,
          notify: () => {}
        }
      )
      expect(queries.mock.calls).toHaveLength(1)
    } finally {
      db.close()
    }
  }
)
