import { describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'

describe('coordinator scheduler recovery lease', () => {
  it('allows one owner, renews it, and only permits takeover after expiry', () => {
    const db = new OrchestrationDb(':memory:')
    const run = db.createCoordinatorRun({ spec: 'resume safely', coordinatorHandle: 'coord' })
    expect(db.claimCoordinatorRunScheduler(run.id, 'runtime-a', 1_000, 1_000)).toBeTruthy()
    expect(db.claimCoordinatorRunScheduler(run.id, 'runtime-b', 1_500, 1_000)).toBeUndefined()
    expect(db.renewCoordinatorRunScheduler(run.id, 'runtime-a', 1_500, 1_000)).toBe(true)
    expect(db.claimCoordinatorRunScheduler(run.id, 'runtime-b', 2_400, 1_000)).toBeUndefined()
    expect(db.claimCoordinatorRunScheduler(run.id, 'runtime-b', 2_501, 1_000)).toBeTruthy()
    expect(db.getCoordinatorRun(run.id)?.scheduler_epoch).toBe(2)
    expect(db.getCoordinatorRun(run.id)?.scheduler_lost_at).toBeTruthy()
    db.close()
  })

  it('does not claim a completed run', () => {
    const db = new OrchestrationDb(':memory:')
    const run = db.createCoordinatorRun({ spec: 'done', coordinatorHandle: 'coord' })
    db.updateCoordinatorRun(run.id, 'completed')
    expect(db.claimCoordinatorRunScheduler(run.id, 'runtime-a')).toBeUndefined()
    db.close()
  })

  it('persists the owning Work so a restart can restore coordinator context', () => {
    const db = new OrchestrationDb(':memory:')
    const work = db.createPersistantWork({
      project: 'Atlas',
      title: 'Recoverable run',
      objective: 'Keep the coordinator attached',
      acceptance: '',
      authority: '',
      state: 'active',
      ownerDispatchId: null
    })
    const run = db.createCoordinatorRun({
      spec: 'resume safely',
      coordinatorHandle: 'coord',
      workId: work.id
    })
    expect(db.getCoordinatorRun(run.id)?.work_id).toBe(work.id)
    db.close()
  })

  it('keeps a dispatched task from being dispatched again after takeover', () => {
    const db = new OrchestrationDb(':memory:')
    const run = db.createCoordinatorRun({ spec: 'resume task graph', coordinatorHandle: 'coord' })
    const taskRun = db.createRun({
      objective: 'resume task graph',
      coordinatorHandle: 'coord',
      coordinatorPaneKey: null
    })
    const task = db.createTask({ runId: taskRun.id, spec: 'run checks' })
    expect(task.status).toBe('ready')
    expect(db.claimCoordinatorRunScheduler(run.id, 'runtime-a', 1_000, 1)).toBeTruthy()
    const dispatch = db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'worker-a',
      creator: { kind: 'system' },
      maxDepth: 4
    })
    expect(db.getTask(task.id)?.status).toBe('dispatched')
    expect(db.claimCoordinatorRunScheduler(run.id, 'runtime-b', 2_001, 1)).toBeTruthy()
    expect(() =>
      db.createDispatchContext({
        taskId: task.id,
        assigneeHandle: 'worker-b',
        creator: { kind: 'system' },
        maxDepth: 4
      })
    ).toThrow(/only ready tasks/)
    expect(db.getDispatchContextById(dispatch.id)?.id).toBe(dispatch.id)
    db.close()
  })
})
