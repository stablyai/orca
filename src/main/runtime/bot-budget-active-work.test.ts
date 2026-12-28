import { botBudgetRemoteSourceId } from '../../shared/bots/bot-budget-remote-source'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BotBudgetTerminalProcessSources } from './bot-budget-terminal-source'
import { expect, it } from 'vitest'
import { OrchestrationDb } from './orchestration/db/orchestration-db'
import { createRootDispatch } from './orchestration/db/root-dispatch-test-fixture'
import {
  retainBotBudgetRemoteAttempt,
  botBudgetRemoteWorkIncarnation,
  botBudgetDispatchWorkEnded,
  activeBotBudgetDispatchIds,
  activeBotBudgetRemoteWork,
  botBudgetRemoteWorkEnded
} from './bot-budget-active-work'

it('keeps active children after their creator closes and retains unproven remote work until a proven stop', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const runId = db.runs.createRun({
      objective: 'budget coverage',
      coordinatorHandle: 'coordinator',
      coordinatorPaneKey: null
    }).id
    const parent = createRootDispatch(
      db,
      db.tasks.createTask({ spec: 'parent', runId }).id,
      'parent-terminal'
    )
    const child = db.dispatches.createDispatchContext({
      taskId: db.tasks.createTask({ spec: 'child', runId }).id,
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
        conversationId: 'conversation',
        taskId: 'task-remote',
        requestKey: 'request-1',
        sendAttempt: 1,
        creatorSessionId: 'orca-parent',
        creatorHandle: null,
        creatorPaneKey: null
      }
    ])
    expect(
      botBudgetRemoteWorkEnded(
        db,
        botBudgetRemoteSourceId({
          conversationId: 'conversation',
          taskId: 'task-remote',
          requestKey: 'request-1'
        })
      )
    ).toBe(false)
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
    expect(
      botBudgetRemoteWorkEnded(
        db,
        botBudgetRemoteSourceId({
          conversationId: 'conversation',
          taskId: 'task-remote',
          requestKey: 'request-1'
        })
      )
    ).toBe(false)
    db.db
      .prepare(
        "UPDATE remote_dispatches SET worker_state='failed' WHERE dispatch_id='remote-dispatch'"
      )
      .run()
    expect(activeBotBudgetRemoteWork(db).map((work) => work.taskId)).toEqual(['task-remote'])
    expect(
      botBudgetRemoteWorkEnded(
        db,
        botBudgetRemoteSourceId({
          conversationId: 'conversation',
          taskId: 'task-remote',
          requestKey: 'request-1'
        })
      )
    ).toBe(false)
    db.db
      .prepare(
        "UPDATE remote_dispatches SET worker_state='stopped' WHERE dispatch_id='remote-dispatch'"
      )
      .run()
    expect(activeBotBudgetRemoteWork(db)).toEqual([])
    expect(
      botBudgetRemoteWorkEnded(
        db,
        botBudgetRemoteSourceId({
          conversationId: 'conversation',
          taskId: 'task-remote',
          requestKey: 'request-1'
        })
      )
    ).toBe(true)
    expect(botBudgetRemoteWorkEnded(db, 'remote-task:task-remote:request-older')).toBe(false)
    expect(botBudgetRemoteWorkEnded(db, 'remote-task:task-remote:request-1')).toBe(false)
  } finally {
    db.close()
  }
})

it('retains uncertified dispatch death until durable process-end evidence arrives', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const run = db.runs.createRun({
      objective: 'exit proof',
      coordinatorHandle: 'coordinator',
      coordinatorPaneKey: null
    })
    const dispatch = createRootDispatch(
      db,
      db.tasks.createTask({ spec: 'work', runId: run.id }).id,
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

it('retains an old remote source identity across replacement and restart until its own worker stops', () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-budget-old-remote-'))
  const path = join(root, 'orchestration.sqlite')
  let db = new OrchestrationDb(path)
  try {
    db.db
      .prepare(`INSERT INTO remote_dispatches(dispatch_id,conversation_id,run_id,environment_id,task_id,status,worker_state)
      VALUES('old-worker','conversation','run','environment','task','failed','failed'),('new-worker','new-conversation','run','environment','task','dispatched','ready')`)
      .run()
    db.db
      .prepare(`INSERT INTO remote_placements(task_id,run_id,environment_id,conversation_id,state,request_key,prior_task_status,dispatch_id,send_attempt)
      VALUES('task','run','environment','conversation','accepted','request-old','ready','old-worker',3)`)
      .run()
    expect(retainBotBudgetRemoteAttempt(db, 'task', 'request-old', 'new-conversation')).toBe(
      botBudgetRemoteSourceId({
        conversationId: 'conversation',
        taskId: 'task',
        requestKey: 'request-old'
      })
    )
    db.db
      .prepare(
        "UPDATE remote_placements SET conversation_id='new-conversation',dispatch_id='new-worker',send_attempt=1 WHERE task_id='task'"
      )
      .run()
    db.close()
    db = new OrchestrationDb(path)
    expect(
      botBudgetRemoteWorkEnded(
        db,
        botBudgetRemoteSourceId({
          conversationId: 'conversation',
          taskId: 'task',
          requestKey: 'request-old'
        })
      )
    ).toBe(false)
    expect(
      botBudgetRemoteWorkIncarnation(
        db,
        botBudgetRemoteSourceId({
          conversationId: 'conversation',
          taskId: 'task',
          requestKey: 'request-old'
        })
      )
    ).toBe('3')
    db.db
      .prepare("UPDATE remote_dispatches SET worker_state='stopped' WHERE dispatch_id='old-worker'")
      .run()
    expect(
      botBudgetRemoteWorkEnded(
        db,
        botBudgetRemoteSourceId({
          conversationId: 'conversation',
          taskId: 'task',
          requestKey: 'request-old'
        })
      )
    ).toBe(true)
    expect(
      botBudgetRemoteWorkEnded(
        db,
        botBudgetRemoteSourceId({
          conversationId: 'new-conversation',
          taskId: 'task',
          requestKey: 'request-old'
        })
      )
    ).toBe(false)
    expect(activeBotBudgetRemoteWork(db).map((work) => work.requestKey)).toEqual(['request-old'])
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})
