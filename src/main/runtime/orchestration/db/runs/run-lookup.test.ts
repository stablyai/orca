import { expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'

it('pages only Runs currently bound to the requested coordinator terminal', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    for (const id of ['a', 'b', 'c', 'd']) {
      db.insertRunRow(id, {
        objective: id,
        coordinatorHandle: id === 'b' ? 'term_other' : 'term_lead',
        coordinatorPaneKey: null
      })
    }
    db.bindRun({ runId: 'd', coordinatorHandle: 'term_new', coordinatorPaneKey: null })
    const filter = { coordinatorHandle: 'term_lead', limit: 1 }
    const first = db.listRuns(filter)
    expect(first.runs.map((run) => run.id)).toEqual(['c'])
    const last = db.listRuns({ ...filter, cursor: first.nextCursor! })
    expect(last.runs.map((run) => run.id)).toEqual(['a'])
    expect(last.nextCursor).toBeNull()
  } finally {
    db.close()
  }
})
