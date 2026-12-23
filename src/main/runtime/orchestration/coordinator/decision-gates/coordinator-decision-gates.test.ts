import { describe, expect, it, onTestFinished } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import { openDecisionGateFromMessage } from './coordinator-decision-gates'

const COERCED_OPTIONS_WARNING =
  'Warning: decision_gate from term_worker sent options that are not a string array; stored them as text labels'

function setup() {
  const db = new OrchestrationDb(':memory:')
  onTestFinished(() => db.close())
  const run = db.createRun({
    objective: 'gated work',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: null
  })
  const task = db.createTask({ runId: run.id, spec: 'needs a decision' })
  const dispatch = db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: 'term_worker',
    creator: { kind: 'terminal', handle: 'term_coordinator' },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  const open = (payload: string) => {
    const logs: string[] = []
    const msg = db.insertMessage({
      runId: run.id,
      from: 'term_worker',
      to: 'term_coordinator',
      subject: 'Proceed?',
      type: 'decision_gate',
      payload
    })
    openDecisionGateFromMessage(db, msg, (line) => logs.push(line))
    return logs
  }
  return { db, task, dispatch, open }
}

describe('openDecisionGateFromMessage', () => {
  it.each([
    { label: 'null', payload: (_taskId: string, _dispatchId: string) => 'null' },
    { label: 'invalid JSON', payload: (_taskId: string, _dispatchId: string) => '{not json' },
    {
      label: 'wrong-typed taskId',
      payload: (_taskId: string, dispatchId: string) =>
        JSON.stringify({ taskId: { id: 1 }, dispatchId, question: 'q' })
    },
    {
      label: 'wrong-typed question',
      payload: (taskId: string, dispatchId: string) =>
        JSON.stringify({ taskId, dispatchId, question: { text: 'q' } })
    }
  ])('logs and ignores a $label payload', ({ payload }) => {
    const { db, task, dispatch, open } = setup()

    expect(open(payload(task.id, dispatch.id))).toContain(
      'Warning: decision_gate payload needs string taskId, dispatchId and question'
    )
    expect(db.listGates()).toEqual([])
    expect(db.getTask(task.id)?.status).toBe('dispatched')
  })

  it('rejects a gate for an unknown task without throwing', () => {
    const { db, dispatch, open } = setup()

    const logs = open(
      JSON.stringify({ taskId: 'task_gone', dispatchId: dispatch.id, question: 'q' })
    )

    expect(logs.at(-1)).toMatch(/^Rejected decision gate from term_worker: Task task_gone/)
    expect(db.listGates()).toEqual([])
  })

  it.each([
    { label: 'string array', options: ['Yes', 'No'], stored: '["Yes","No"]', coerced: false },
    { label: 'empty string', options: '', stored: '[]', coerced: false },
    { label: 'a non-array', options: 'A or B', stored: '["A or B"]', coerced: true },
    {
      label: 'scalar entries',
      options: [1, true, 'Approve'],
      stored: '["1","true","Approve"]',
      coerced: true
    },
    {
      label: 'object entries',
      options: ['Approve', { label: 'B' }, null],
      stored: JSON.stringify(['Approve', '{"label":"B"}', 'null']),
      coerced: true
    }
  ])('opens the gate with $label options', ({ options, stored, coerced }) => {
    const { db, task, dispatch, open } = setup()

    const logs = open(
      JSON.stringify({ taskId: task.id, dispatchId: dispatch.id, question: 'q', options })
    )

    expect(db.listGates()).toMatchObject([{ task_id: task.id, question: 'q', options: stored }])
    expect(db.getTask(task.id)?.status).toBe('blocked')
    expect(logs.includes(COERCED_OPTIONS_WARNING)).toBe(coerced)
  })
})
