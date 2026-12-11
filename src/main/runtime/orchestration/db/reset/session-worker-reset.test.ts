import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { createOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { OrchestrationDb } from '../orchestration-db'

it('only a committed reset invalidates removed worker links for each creator', async () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const parent = createOrcaSessionId(randomUUID)
    const child = createOrcaSessionId(randomUUID)
    const run = db.createRun({
      objective: 'reset fixture',
      coordinatorHandle: 'coord',
      coordinatorPaneKey: null
    })
    const create = (label: string) => {
      const task = db.createTask({ runId: run.id, spec: label })
      return db.createDispatchContext({
        taskId: task.id,
        assigneeHandle: label,
        creator: { kind: 'terminal', handle: 'coord', orcaSessionId: parent },
        maxDepth: 4
      })
    }
    const launched = create('launch')
    const assigned = create('assign')
    const effects = JSON.stringify([
      { kind: 'terminal', role: 'agent', action: 'created', sessionId: child }
    ])
    db.db
      .prepare("INSERT INTO worker_dispatches (dispatch_id,state,effects) VALUES (?, 'ready', ?)")
      .run(launched.id, effects)
    db.db
      .prepare('UPDATE dispatch_contexts SET assignee_orca_session_id = ? WHERE id IN (?, ?)')
      .run(child, assigned.id, launched.id)
    expect(db.listSessionWorkerCandidates(parent, 2)).toEqual([
      { child, effects: null },
      { child, effects }
    ])
    await Promise.resolve()
    const notices: string[] = []
    db.sessionWorkersListener = (id) => notices.push(id)
    expect(() =>
      db.runResetTransaction('DELETE FROM missing_reset_fixture', { removesDispatches: true })
    ).toThrow()
    await Promise.resolve()
    expect(notices).toEqual([])
    db.resetTasks()
    await Promise.resolve()
    expect(notices).toEqual([parent])
    expect(db.listSessionWorkerCandidates(parent, 2)).toEqual([])
  } finally {
    db.close()
  }
})
