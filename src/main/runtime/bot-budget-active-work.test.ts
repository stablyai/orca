import { BotBudgetTerminalProcessSources } from './bot-budget-terminal-source'
import { expect, it } from 'vitest'
import { OrchestrationDb } from './orchestration/db/orchestration-db'
import { createRootDispatch } from './orchestration/db/root-dispatch-test-fixture'
import {
  botBudgetDispatchWorkEnded,
  activeBotBudgetDispatchIds,
  activeBotBudgetRemoteWork,
  botBudgetRemoteWorkEnded
} from './bot-budget-active-work'

it('keeps active children after their creator closes and retains unproven remote work until a proven stop', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const runId = db.createRun({
      objective: 'budget coverage',
      coordinatorHandle: 'coordinator',
      coordinatorPaneKey: null
    }).id
    const parent = createRootDispatch(
      db,
      db.createTask({ spec: 'parent', runId }).id,
      'parent-terminal'
    )
    const child = db.createDispatchContext({
      taskId: db.createTask({ spec: 'child', runId }).id,
      assigneeHandle: 'child-terminal',
      creator: { kind: 'terminal', handle: 'parent-terminal' },
      maxDepth: 10
    })
    expect(child.creator_dispatch_id).toBe(parent.id)
    db.db
      .prepare(
        "UPDATE dispatch_contexts SET status='completed',completed_at=datetime('now') WHERE id=?"
      )
      .run(parent.id)
    expect(activeBotBudgetDispatchIds(db)).toEqual([child.id])
    db.db
      .prepare(`INSERT INTO remote_placements(task_id,run_id,environment_id,conversation_id,state,request_key,prior_task_status,creator_orca_session_id)
      VALUES('task-remote','run-remote','environment','conversation','reserved','request-1','ready','orca-parent')`)
      .run()
    expect(activeBotBudgetRemoteWork(db)).toEqual([
      {
        taskId: 'task-remote',
        requestKey: 'request-1',
        sendAttempt: 1,
        creatorSessionId: 'orca-parent',
        creatorHandle: null,
        creatorPaneKey: null
      }
    ])
    expect(botBudgetRemoteWorkEnded(db, 'remote-task:task-remote:request-1')).toBe(false)
    db.db
      .prepare(`INSERT INTO remote_dispatches(dispatch_id,conversation_id,run_id,environment_id,task_id,status,worker_state)
      VALUES('remote-dispatch','conversation','run-remote','environment','task-remote','completed','succeeded')`)
      .run()
    db.db
      .prepare(
        "UPDATE remote_placements SET state='accepted',dispatch_id='remote-dispatch' WHERE task_id='task-remote'"
      )
      .run()
    expect(activeBotBudgetRemoteWork(db).map((work) => work.taskId)).toEqual(['task-remote'])
    expect(botBudgetRemoteWorkEnded(db, 'remote-task:task-remote:request-1')).toBe(false)
    db.db
      .prepare(
        "UPDATE remote_dispatches SET worker_state='failed' WHERE dispatch_id='remote-dispatch'"
      )
      .run()
    expect(activeBotBudgetRemoteWork(db).map((work) => work.taskId)).toEqual(['task-remote'])
    expect(botBudgetRemoteWorkEnded(db, 'remote-task:task-remote:request-1')).toBe(false)
    db.db
      .prepare(
        "UPDATE remote_dispatches SET worker_state='stopped' WHERE dispatch_id='remote-dispatch'"
      )
      .run()
    expect(activeBotBudgetRemoteWork(db)).toEqual([])
    expect(botBudgetRemoteWorkEnded(db, 'remote-task:task-remote:request-1')).toBe(true)
    expect(botBudgetRemoteWorkEnded(db, 'remote-task:task-remote:request-older')).toBe(false)
  } finally {
    db.close()
  }
})

it('retains uncertified dispatch death until durable process-end evidence arrives', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const run = db.createRun({
      objective: 'exit proof',
      coordinatorHandle: 'coordinator',
      coordinatorPaneKey: null
    })
    const dispatch = createRootDispatch(
      db,
      db.createTask({ spec: 'work', runId: run.id }).id,
      'terminal'
    )
    db.db
      .prepare("INSERT INTO worker_dispatches(dispatch_id,state) VALUES(?,'failed')")
      .run(dispatch.id)
    expect(botBudgetDispatchWorkEnded(db, dispatch.id)).toBe(false)
    db.db
      .prepare("UPDATE worker_dispatches SET state='stopped' WHERE dispatch_id=?")
      .run(dispatch.id)
    expect(botBudgetDispatchWorkEnded(db, dispatch.id)).toBe(true)
    db.db
      .prepare("UPDATE worker_dispatches SET state='failed' WHERE dispatch_id=?")
      .run(dispatch.id)
    db.db
      .prepare("UPDATE dispatch_contexts SET termination_reason='exited' WHERE id=?")
      .run(dispatch.id)
    expect(botBudgetDispatchWorkEnded(db, dispatch.id)).toBe(true)
  } finally {
    db.close()
  }
})

it('keeps an unversioned process source stable while separating a successor reusing its PTY id', () => {
  const sources = new BotBudgetTerminalProcessSources('host-runtime')
  const exiting = { ptyId: 'pty-reused', incarnationId: null }
  const successor = { ptyId: 'pty-reused', incarnationId: null }
  expect(sources.of(exiting, 4)).toBe('terminal-process:["pty-reused","runtime:host-runtime:4"]')
  expect(sources.of(successor, 5)).toBe('terminal-process:["pty-reused","runtime:host-runtime:5"]')
  expect(sources.of(exiting, 6)).toBe('terminal-process:["pty-reused","runtime:host-runtime:4"]')
})
