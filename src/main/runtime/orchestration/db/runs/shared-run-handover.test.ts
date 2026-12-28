import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { afterEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { runIdsWithPointerWorkBoundToPane } from './run-pane-pointer-work'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { handOverCoordinatorChatRuns, handOverCoordinatorRuns } from './run-coordinator-handover'

let db: OrchestrationDb
afterEach(() => db?.close())

it('preserves the destination pane and pending delivery when a shared coordinator hands over', () => {
  db = new OrchestrationDb(':memory:')
  const from = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a01')
  const to = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a02')
  const run = db.runs.createRun({
    objective: 'shared work',
    shared: true,
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: from
  })
  db.runBindings.bindRun({
    runId: run.id,
    coordinatorHandle: 'term_home',
    coordinatorPaneKey: 'pane-home',
    coordinatorOrcaSessionId: to
  })
  db.messages.insertMessage({
    runId: run.id,
    from: 'worker',
    to: `run:${run.id}`,
    subject: 'pending report'
  })
  const batch = db.runDeliveries.getOrCreateRunDelivery({ runId: run.id, consumerGeneration: 1 })!
  db.messages.insertMessage({
    runId: run.id,
    from: 'worker',
    to: formatOrcaSessionAddress(to),
    subject: 'direct report'
  })

  expect(handOverCoordinatorChatRuns(db, from, to)).toBe(true)
  expect(db.runs.firstRunBoundToPane('pane-home')?.id).toBe(run.id)
  expect(runIdsWithPointerWorkBoundToPane(db, 'pane-home')).toEqual([run.id])
  expect(db.mailboxDeliveries.getDeliveryRaw(batch.delivery.id)?.status).toBe('outstanding')
  expect(db.runDeliveries.getUnreadRunMailbox(run.id).map((row) => row.subject)).toEqual([
    'pending report',
    'direct report'
  ])
})

it('points a report again when the terminal it was pointed at hands over, keeping other pointers', () => {
  db = new OrchestrationDb(':memory:')
  const run = db.runs.createRun({
    objective: 'shared work',
    shared: true,
    coordinatorHandle: 'term_first',
    coordinatorPaneKey: 'pane-first'
  })
  const second = { terminalHandle: 'term_second', paneKey: 'pane-second', orcaSessionId: null }
  db.runBindings.bindRun({
    runId: run.id,
    coordinatorHandle: second.terminalHandle,
    coordinatorPaneKey: second.paneKey
  })
  for (const pty of ['pty-first', 'pty-second']) {
    db.messages.insertMessage({ runId: run.id, from: 'worker', to: `run:${run.id}`, subject: pty })
  }
  db.db.exec(`UPDATE messages SET delivered_at = datetime('now'), pointer_pty_id = subject,
    pointer_process_incarnation = 'one', pointer_enter_pending = 0`)

  handOverCoordinatorRuns(db, second, testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a03'), {
    departedPtyId: 'pty-second'
  })
  expect(db.db.prepare('SELECT subject FROM messages WHERE delivered_at IS NULL').all()).toEqual([
    { subject: 'pty-second' }
  ])
})
