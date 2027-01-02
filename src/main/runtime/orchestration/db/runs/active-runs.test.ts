import { afterEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import {
  clearUndecidedGoneWorker,
  recordUndecidedGoneWorker
} from '../worker-presence/worker-presence-store'
import { activeRunIds } from './active-runs'

let db: OrchestrationDb
afterEach(() => db.close())

function runWithTask(status: string, attempts: [worker: string, reason?: string][] = []) {
  const run = db.runs.createRun({
    objective: 'signup page',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const task = db.tasks.createTask({ runId: run.id, spec: 'check the signup page' })
  for (const [worker, reason = null] of attempts) {
    const [state, stage = 'any'] = worker.split('/')
    db.db.prepare("UPDATE tasks SET status = 'ready' WHERE id = ?").run(task.id)
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      startOptions: {}
    })
    db.db
      .prepare(
        "UPDATE dispatch_contexts SET status = 'failed', termination_reason = ?, completed_at = ? WHERE id = ?"
      )
      .run(reason, '2026-01-02T03:04:05.000Z', dispatch.id)
    db.db
      .prepare('UPDATE worker_dispatches SET state = ?, stage = ? WHERE dispatch_id = ?')
      .run(state, stage, dispatch.id)
  }
  db.db.prepare('UPDATE tasks SET status = ? WHERE id = ?').run(status, task.id)
  return { runId: run.id, taskId: task.id }
}

const isOpen = (runId: string) => activeRunIds(db, [runId], 'unfinished').length === 1

it.each<[string, string, [string, string?][], boolean]>([
  ['stopped', 'blocked', [['stopped']], false],
  ['given up', 'blocked', [['abandoned/abandoned']], false],
  ['closed', 'ready', [['failed', 'operator_close']], false],
  [
    'crashed, then closed',
    'ready',
    [
      ['failed', 'exited'],
      ['failed', 'operator_close']
    ],
    false
  ],
  ['never started', 'ready', [], true],
  ['blocked by hand', 'blocked', [], true],
  ['stop asked for, not proven', 'blocked', [['stop_unknown']], true],
  ['start not proven', 'blocked', [['start_unknown']], true],
  ['crashed', 'ready', [['failed', 'exited']], true],
  ['lost in a restart', 'ready', [['abandoned/terminal_missing']], true],
  ['stopped, but its turn may run on', 'blocked', [['abandoned/agent_turn_unproven']], true],
  ['stopped, then made ready again', 'ready', [['stopped']], true],
  [
    'stopped without proof that its turn ended, then retried and stopped',
    'blocked',
    [['abandoned/agent_turn_unproven'], ['stopped']],
    true
  ],
  ['given up, then retried and stopped', 'blocked', [['abandoned/abandoned'], ['stopped']], false],
  ['stopped, then crashed', 'ready', [['stopped'], ['failed', 'exited']], true]
])('a Task whose worker was %s', (_name, status, attempts, open) => {
  db = new OrchestrationDb(':memory:')
  const { runId } = runWithTask(status, attempts)
  expect(isOpen(runId)).toBe(open)
  // Closing by itself asks without 'unfinished', and still keeps every one of them.
  expect(activeRunIds(db, [runId])).toEqual([runId])
})

it.each<[string, string, [string, string?]]>([
  ['stopped', 'blocked', ['stopped']],
  ['closed', 'ready', ['failed', 'operator_close']]
])(
  'stays open while a decision waits after its worker was %s, and once it is answered',
  (_name, status, attempt) => {
    db = new OrchestrationDb(':memory:')
    const { runId, taskId } = runWithTask(status, [attempt])
    const gate = db.decisionGates.createGate({ taskId, question: 'Which one?' })
    expect(isOpen(runId)).toBe(true)
    db.decisionGates.resolveGate(gate.id, 'the first')
    // In the second the worker ended: an answer is stored without milliseconds.
    db.db.exec(`UPDATE dispatch_contexts SET completed_at = '2026-01-02T03:04:05.250Z';
      UPDATE decision_gates SET resolved_at = '2026-01-02 03:04:05'`)
    expect(isOpen(runId)).toBe(true)
  }
)

it.each<[string, string | null, number, number, boolean]>([
  ['stopped there', 'stopped', 0, 0, false],
  ['stopped there, its helpers not yet', 'stopped', 0, 1, true],
  ['given up here while it was away', 'ready', 2, 0, false],
  ['given up here with a stop still owed', 'ready', 2, 1, true],
  ['asked to stop while it was away', 'ready', 1, 1, true],
  ['given up or lost there, it does not say which', 'abandoned', 0, 0, true],
  ['not reported yet', null, 1, 0, true]
])(
  'a Task on a paired computer whose worker was %s',
  (_name, state, settledHere, stopOwed, open) => {
    db = new OrchestrationDb(':memory:')
    const { runId, taskId } = runWithTask('blocked')
    db.db
      .prepare(
        `INSERT INTO remote_placements (task_id, run_id, environment_id, conversation_id, state, request_key, prior_task_status, dispatch_id)
       VALUES (?, ?, 'env', 'conversation', 'accepted', 'key', 'ready', 'ctx_there')`
      )
      .run(taskId, runId)
    db.db
      .prepare(
        `INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, environment_id, task_id, status, worker_state, task_settled_here, stop_owed)
       VALUES ('ctx_there', 'conversation', ?, 'env', ?, ?, ?, ?, ?)`
      )
      .run(
        runId,
        taskId,
        state === 'stopped' ? 'failed' : 'dispatched',
        state,
        settledHere,
        stopOwed
      )
    expect(isOpen(runId)).toBe(open)
  }
)

it('stays open until it is reported that a closed worker is gone', () => {
  db = new OrchestrationDb(':memory:')
  const { runId, taskId } = runWithTask('ready', [['failed', 'operator_close']])
  const { id } = db.dispatches.getDispatchContext(taskId)!
  recordUndecidedGoneWorker(db, id)
  expect(isOpen(runId)).toBe(true)
  clearUndecidedGoneWorker(db, id)
  expect(isOpen(runId)).toBe(false)
})

it('stays open while an older attempt on a paired computer still owes its stop', () => {
  db = new OrchestrationDb(':memory:')
  // Stopped there without proof for its helpers, then retried here and stopped.
  const { runId, taskId } = runWithTask('blocked', [['stopped']])
  db.db
    .prepare(
      `INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, environment_id, task_id, status, worker_state, stop_owed)
       VALUES ('ctx_there', 'conversation', ?, 'env', ?, 'failed', 'stopped', 1)`
    )
    .run(runId, taskId)
  expect(isOpen(runId)).toBe(true)
  db.db.exec('UPDATE remote_dispatches SET stop_owed = 0')
  expect(isOpen(runId)).toBe(false)
  // It may have been stopped there without proof that its turn ended.
  db.db.exec("UPDATE remote_dispatches SET worker_state = 'abandoned'")
  expect(isOpen(runId)).toBe(true)
})
