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
    const task = db.tasks.createTask({ runId, spec: 'needs one decision' })
    const gate = db.decisionGates.createGate({ taskId: task.id, question: 'Proceed?' })

    expect(db.decisionGates.resolveGate(gate.id, 'yes')).toMatchObject({
      status: 'resolved',
      resolution: 'yes'
    })
    expect(db.decisionGates.resolveGate(gate.id, 'yes')).toMatchObject({
      status: 'resolved',
      resolution: 'yes'
    })
    expect(() => db?.decisionGates.resolveGate(gate.id, 'no')).toThrowError(
      expect.objectContaining({ code: 'answer_conflict' })
    )
    expect(db.decisionGates.getGate(gate.id)).toMatchObject({
      status: 'resolved',
      resolution: 'yes'
    })
    expect(db.tasks.getTask(task.id)?.status).toBe('ready')
  })

  it('leaves a task that moved past ready alone when the answer is replayed', () => {
    db = new OrchestrationDb(':memory:')
    const task = db.tasks.createTask({ runId, spec: 'moved on' })
    const gate = db.decisionGates.createGate({ taskId: task.id, question: 'Proceed?' })
    db.decisionGates.resolveGate(gate.id, 'yes')
    db.taskStatus.updateTaskStatus(task.id, 'failed')

    expect(db.decisionGates.resolveGate(gate.id, 'yes')).toMatchObject({
      status: 'resolved',
      resolution: 'yes'
    })
    expect(db.tasks.getTask(task.id)?.status).toBe('failed')
  })

  it('keeps a task with an unfinished dependency pending until the dependency completes', () => {
    db = new OrchestrationDb(':memory:')
    const dependency = db.tasks.createTask({ runId, spec: 'first' })
    const task = db.tasks.createTask({ runId, spec: 'second', deps: [dependency.id] })
    const gate = db.decisionGates.createGate({ taskId: task.id, question: 'Proceed?' })

    db.decisionGates.resolveGate(gate.id, 'yes')
    expect(db.tasks.getTask(task.id)?.status).toBe('pending')

    db.taskStatus.updateTaskStatus(dependency.id, 'completed')
    expect(db.tasks.getTask(task.id)?.status).toBe('ready')
  })

  it('keeps a task blocked until its last pending gate is answered', () => {
    db = new OrchestrationDb(':memory:')
    const task = db.tasks.createTask({ runId, spec: 'needs two decisions' })
    const first = db.decisionGates.createGate({ taskId: task.id, question: 'Schema?' })
    const second = db.decisionGates.createGate({ taskId: task.id, question: 'Rollout?' })

    db.decisionGates.resolveGate(first.id, 'yes')
    expect(db.tasks.getTask(task.id)?.status).toBe('blocked')

    db.decisionGates.resolveGate(second.id, 'yes')
    expect(db.tasks.getTask(task.id)?.status).toBe('ready')
  })

  it('leaves a completed task with a pending gate completed through answer and reblock', () => {
    db = new OrchestrationDb(':memory:')
    const task = db.tasks.createTask({ runId, spec: 'finished without the gate' })
    const gate = db.decisionGates.createGate({ taskId: task.id, question: 'Proceed?' })
    db.taskStatus.updateTaskStatus(task.id, 'completed', 'done')
    const later = db.decisionGates.createGate({ taskId: task.id, question: 'Merge it?' })

    reblockTasksWithPendingGates(db)
    expect(db.tasks.getTask(task.id)).toMatchObject({ status: 'completed', result: 'done' })

    db.decisionGates.resolveGate(gate.id, 'yes')
    db.decisionGates.resolveGate(later.id, 'yes')
    expect(db.tasks.getTask(task.id)).toMatchObject({ status: 'completed', result: 'done' })
    expect(db.decisionGates.getGate(gate.id)).toMatchObject({
      status: 'resolved',
      resolution: 'yes'
    })
  })

  it('leaves a task started past its gate dispatched and reblocks it once the dispatch ends', () => {
    db = new OrchestrationDb(':memory:')
    const task = db.tasks.createTask({ runId, spec: 'started past the gate' })
    db.decisionGates.createGate({ taskId: task.id, question: 'Proceed?' })
    db.taskStatus.updateTaskStatus(task.id, 'ready')
    const dispatch = db.dispatches.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_worker',
      creator: { kind: 'terminal', handle: 'term_coordinator' },
      maxDepth: 1
    })

    reblockTasksWithPendingGates(db)
    expect(db.tasks.getTask(task.id)?.status).toBe('dispatched')

    db.dispatchCompletion.failDispatch(dispatch.id, 'worker exited')
    reblockTasksWithPendingGates(db)
    expect(db.tasks.getTask(task.id)?.status).toBe('blocked')
  })

  it('refuses to retry a failed worker dispatch while a decision gate is pending', () => {
    db = new OrchestrationDb(':memory:')
    const task = db.tasks.createTask({ runId, spec: 'needs approval before retry' })
    const initial = db.workerStarts.createStartingWorkerDispatch({
      taskId: task.id,
      startOptions: {},
      creator: { kind: 'terminal', handle: 'term_coordinator' },
      maxDepth: 1
    })
    db.workerDispatches.failWorkerStart(initial.dispatch.id, 'agent_readiness', 'crashed')
    const gate = db.decisionGates.createGate({ taskId: task.id, question: 'Approve retry?' })
    expect(db.tasks.getTask(task.id)?.status).toBe('blocked')

    expect(() =>
      db?.workerStarts.createStartingWorkerDispatch({
        taskId: task.id,
        retryOf: initial.dispatch.id,
        startOptions: {},
        creator: { kind: 'terminal', handle: 'term_coordinator' },
        maxDepth: 1
      })
    ).toThrowError(expect.objectContaining({ code: 'task_not_startable' }))
    expect(db.tasks.getTask(task.id)?.status).toBe('blocked')
    expect(db.dispatches.getDispatchContext(task.id)?.id).toBe(initial.dispatch.id)

    db.decisionGates.resolveGate(gate.id, 'yes')
    const retry = db.workerStarts.createStartingWorkerDispatch({
      taskId: task.id,
      retryOf: initial.dispatch.id,
      startOptions: {},
      creator: { kind: 'terminal', handle: 'term_coordinator' },
      maxDepth: 1
    })
    expect(retry.dispatch.id).not.toBe(initial.dispatch.id)
    expect(db.tasks.getTask(task.id)?.status).toBe('dispatched')
  })
})
