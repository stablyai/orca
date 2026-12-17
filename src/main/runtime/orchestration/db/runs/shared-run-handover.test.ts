import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { afterEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { handOverCoordinatorChatRuns } from './run-coordinator-handover'

let db: OrchestrationDb
afterEach(() => db?.close())

it('preserves the destination pane and pending delivery when a shared coordinator hands over', () => {
  db = new OrchestrationDb(':memory:')
  const from = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a01')
  const to = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a02')
  const run = db.createRun({
    objective: 'shared work',
    shared: true,
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: from
  })
  db.bindRun({
    runId: run.id,
    coordinatorHandle: 'term_home',
    coordinatorPaneKey: 'pane-home',
    coordinatorOrcaSessionId: to
  })
  db.insertMessage({
    runId: run.id,
    from: 'worker',
    to: `run:${run.id}`,
    subject: 'pending report'
  })
  const batch = db.getOrCreateRunDelivery({ runId: run.id, consumerGeneration: 1 })!
  db.insertMessage({
    runId: run.id,
    from: 'worker',
    to: formatOrcaSessionAddress(to),
    subject: 'direct report'
  })

  expect(handOverCoordinatorChatRuns(db, from, to)).toBe(true)
  expect(db.firstRunBoundToPane('pane-home')?.id).toBe(run.id)
  expect(db.runIdsWithPointerWorkBoundToPane('pane-home')).toEqual([run.id])
  expect(db.getDeliveryRaw(batch.delivery.id)?.status).toBe('outstanding')
  expect(db.getUnreadRunMailbox(run.id).map((row) => row.subject)).toEqual([
    'pending report',
    'direct report'
  ])
})
