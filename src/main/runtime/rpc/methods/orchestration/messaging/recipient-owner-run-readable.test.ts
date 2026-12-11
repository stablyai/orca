import { afterEach, describe, expect, it } from 'vitest'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { ownerRunReadableIn } from './recipient-owner-run-readable'

const CLOSED = testOrcaSessionId('5f2a7c90-3d21-4d4b-8a67-0c1e2b3d4e01')

let db: OrchestrationDb
afterEach(() => db.close())

const readable = (runId: string) => ownerRunReadableIn(db, null, null)(runId)

describe('whether mail sent now would reach a Run’s reader', () => {
  it('counts a pane coordinator, and not a Run whose coordinator was cleared', () => {
    db = new OrchestrationDb(':memory:')
    const pane = db.createRun({
      objective: 'pane work',
      coordinatorHandle: null,
      coordinatorPaneKey: 'pane-1',
      coordinatorOrcaSessionId: null
    })
    const unbound = db.createRun({
      objective: 'finished work',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: CLOSED
    })
    db.db
      .prepare(
        `UPDATE runs SET coordinator_orca_session_id = NULL, coordinator_orca_session_id_generation = NULL,
           consumer_generation = consumer_generation + 1 WHERE id = ?`
      )
      .run(unbound.id)
    expect(readable(pane.id)).toBe(true)
    expect(readable(unbound.id)).toBe(false)
  })

  it('does not count a coordinator stamped for an older generation', () => {
    db = new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective: 'stale work',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: CLOSED
    })
    db.db
      .prepare('UPDATE runs SET consumer_generation = consumer_generation + 1 WHERE id = ?')
      .run(run.id)
    expect(readable(run.id)).toBe(false)
  })
})
