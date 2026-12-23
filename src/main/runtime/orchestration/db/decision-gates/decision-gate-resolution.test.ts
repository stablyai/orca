import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { reblockTasksWithPendingGates } from '../../coordinator/decision-gates/coordinator-decision-gates'

const runId = 'run_legacy_local'
let db: OrchestrationDb | undefined

afterEach(() => {
  db?.close()
  db = undefined
})

describe('decision gate resolution', () => {
  it('keeps the first answer, replays it, and refuses a different one', () => {
    db = new OrchestrationDb(':memory:')
    const task = db.createTask({ runId, spec: 'needs one decision' })
    const gate = db.createGate({ taskId: task.id, question: 'Proceed?' })

    expect(db.resolveGate(gate.id, 'yes')).toMatchObject({ status: 'resolved', resolution: 'yes' })
    expect(db.resolveGate(gate.id, 'yes')).toMatchObject({ status: 'resolved', resolution: 'yes' })
    expect(() => db?.resolveGate(gate.id, 'no')).toThrowError(
      expect.objectContaining({ code: 'answer_conflict' })
    )
    expect(db.getGate(gate.id)).toMatchObject({ status: 'resolved', resolution: 'yes' })
    expect(db.getTask(task.id)?.status).toBe('ready')
  })

  it('leaves a task that moved past ready alone when the answer is replayed', () => {
    db = new OrchestrationDb(':memory:')
    const task = db.createTask({ runId, spec: 'moved on' })
    const gate = db.createGate({ taskId: task.id, question: 'Proceed?' })
    db.resolveGate(gate.id, 'yes')
    db.updateTaskStatus(task.id, 'failed')

    expect(db.resolveGate(gate.id, 'yes')).toMatchObject({ status: 'resolved', resolution: 'yes' })
    expect(db.getTask(task.id)?.status).toBe('failed')
  })

  it('keeps a task with an unfinished dependency pending until the dependency completes', () => {
    db = new OrchestrationDb(':memory:')
    const dependency = db.createTask({ runId, spec: 'first' })
    const task = db.createTask({ runId, spec: 'second', deps: [dependency.id] })
    const gate = db.createGate({ taskId: task.id, question: 'Proceed?' })

    db.resolveGate(gate.id, 'yes')
    expect(db.getTask(task.id)?.status).toBe('pending')

    db.updateTaskStatus(dependency.id, 'completed')
    expect(db.getTask(task.id)?.status).toBe('ready')
  })

  it('keeps a task blocked until its last pending gate is answered', () => {
    db = new OrchestrationDb(':memory:')
    const task = db.createTask({ runId, spec: 'needs two decisions' })
    const first = db.createGate({ taskId: task.id, question: 'Schema?' })
    const second = db.createGate({ taskId: task.id, question: 'Rollout?' })

    db.resolveGate(first.id, 'yes')
    expect(db.getTask(task.id)?.status).toBe('blocked')

    db.resolveGate(second.id, 'yes')
    expect(db.getTask(task.id)?.status).toBe('ready')
  })

  it('leaves a completed task with a pending gate completed through answer and reblock', () => {
    db = new OrchestrationDb(':memory:')
    const task = db.createTask({ runId, spec: 'finished without the gate' })
    const gate = db.createGate({ taskId: task.id, question: 'Proceed?' })
    db.updateTaskStatus(task.id, 'completed', 'done')

    reblockTasksWithPendingGates(db)
    expect(db.getTask(task.id)).toMatchObject({ status: 'completed', result: 'done' })

    db.resolveGate(gate.id, 'yes')
    expect(db.getTask(task.id)).toMatchObject({ status: 'completed', result: 'done' })
    expect(db.getGate(gate.id)).toMatchObject({ status: 'resolved', resolution: 'yes' })
  })

  it('leaves a task started past its gate dispatched and reblocks it once the dispatch ends', () => {
    db = new OrchestrationDb(':memory:')
    const task = db.createTask({ runId, spec: 'started past the gate' })
    db.createGate({ taskId: task.id, question: 'Proceed?' })
    db.updateTaskStatus(task.id, 'ready')
    const dispatch = db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_worker',
      creator: { kind: 'terminal', handle: 'term_coordinator' },
      maxDepth: 1
    })

    reblockTasksWithPendingGates(db)
    expect(db.getTask(task.id)?.status).toBe('dispatched')

    db.failDispatch(dispatch.id, 'worker exited')
    reblockTasksWithPendingGates(db)
    expect(db.getTask(task.id)?.status).toBe('blocked')
  })

  it('refuses to retry a failed worker dispatch while a decision gate is pending', () => {
    db = new OrchestrationDb(':memory:')
    const task = db.createTask({ runId, spec: 'needs approval before retry' })
    const initial = db.createStartingWorkerDispatch({
      taskId: task.id,
      startOptions: {},
      creator: { kind: 'terminal', handle: 'term_coordinator' },
      maxDepth: 1
    })
    db.failWorkerStart(initial.dispatch.id, 'agent_readiness', 'crashed')
    const gate = db.createGate({ taskId: task.id, question: 'Approve retry?' })
    expect(db.getTask(task.id)?.status).toBe('blocked')

    expect(() =>
      db?.createStartingWorkerDispatch({
        taskId: task.id,
        retryOf: initial.dispatch.id,
        startOptions: {},
        creator: { kind: 'terminal', handle: 'term_coordinator' },
        maxDepth: 1
      })
    ).toThrowError(expect.objectContaining({ code: 'task_not_startable' }))
    expect(db.getTask(task.id)?.status).toBe('blocked')
    expect(db.getDispatchContext(task.id)?.id).toBe(initial.dispatch.id)

    db.resolveGate(gate.id, 'yes')
    const retry = db.createStartingWorkerDispatch({
      taskId: task.id,
      retryOf: initial.dispatch.id,
      startOptions: {},
      creator: { kind: 'terminal', handle: 'term_coordinator' },
      maxDepth: 1
    })
    expect(retry.dispatch.id).not.toBe(initial.dispatch.id)
    expect(db.getTask(task.id)?.status).toBe('dispatched')
  })
})
