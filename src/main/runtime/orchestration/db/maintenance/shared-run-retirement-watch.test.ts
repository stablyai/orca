import { afterEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { joinSharedRun } from '../runs/shared-run-coordinators'
import { isRetiringRunWritten, watchRetiringRun } from './run-retirement-write-watch'

let db: OrchestrationDb
afterEach(() => db?.close())

it('invalidates a retirement pass when a coordinator joins without writing mail or handle rows', () => {
  db = new OrchestrationDb(':memory:')
  const run = db.runs.createRun({
    objective: 'shared work',
    shared: true,
    coordinatorHandle: 'term_first',
    coordinatorPaneKey: 'pane-first'
  })
  db.runCoordinatorMail.rememberRunCoordinatorHandle(run.id, 'term_second')
  watchRetiringRun(db, run.id)
  expect(isRetiringRunWritten(db)).toBe(false)

  db.db.exec('BEGIN IMMEDIATE')
  joinSharedRun(db, run.id, {
    terminalHandle: 'term_second',
    paneKey: 'pane-second',
    orcaSessionId: null
  })
  db.db.exec('COMMIT')

  expect(isRetiringRunWritten(db)).toBe(true)
  expect(db.runs.firstRunBoundToPane('pane-second')?.id).toBe(run.id)
})
