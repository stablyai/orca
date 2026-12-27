import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { reconcileLifecycleMessage } from './lifecycle-reconciliation'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'

describe('lifecycle reconciliation', () => {
  let db: OrchestrationDb

  afterEach(() => db?.close())

  // Leaf UUIDs survive pane break-out; the tab half of paneKey can change.
  const LEAF_A = '11111111-1111-1111-8111-111111111111'
  const LEAF_B = '22222222-2222-4222-9222-222222222222'

  it('keeps worker report settlement nested in its caller transaction', () => {
    db = new OrchestrationDb(':memory:')
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'work' })
    const dispatch = createRootDispatch(db, task.id, 'term_worker')
    db.db.exec('BEGIN IMMEDIATE')

    expect(
      db.workerReports.settleWorkerReport({
        taskId: task.id,
        dispatchId: dispatch.id,
        outcome: 'succeeded',
        result: 'done'
      })
    ).toMatchObject({ action: 'settled', duplicate: false })
    expect(db.tasks.getTask(task.id)?.status).toBe('completed')
    db.db.exec('ROLLBACK')

    expect(db.tasks.getTask(task.id)?.status).toBe('dispatched')
    expect(db.dispatches.getDispatchContextById(dispatch.id)?.status).toBe('dispatched')
  })

  it('replays an identical terminal outcome without mutating settled state', () => {
    db = new OrchestrationDb(':memory:')
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'work' })
    const dispatch = createRootDispatch(db, task.id, 'term_worker')
    const makeMessage = () =>
      db.messages.insertMessage({
        runId: 'run_legacy_local',
        from: 'term_worker',
        to: 'term_coordinator',
        subject: 'Done',
        type: 'worker_done',
        payload: JSON.stringify({ taskId: task.id, dispatchId: dispatch.id, outcome: 'succeeded' })
      })

    expect(reconcileLifecycleMessage(db, makeMessage()).action).toBe('completed')
    const result = db.tasks.getTask(task.id)?.result
    expect(reconcileLifecycleMessage(db, makeMessage()).action).toBe('completed')
    expect(db.tasks.getTask(task.id)?.result).toBe(result)
  })

  it('keeps a report it accepted when the Task is retried before the reread', () => {
    db = new OrchestrationDb(':memory:')
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'work' })
    const dispatch = createRootDispatch(db, task.id, 'term_worker')
    const payload = JSON.stringify({ taskId: task.id, dispatchId: dispatch.id, outcome: 'failed' })
    const message = db.messages.insertMessage({
      runId: 'run_legacy_local',
      from: 'term_worker',
      to: 'term_coordinator',
      subject: 'Migration failed',
      type: 'worker_done',
      payload
    })
    expect(reconcileLifecycleMessage(db, message).action).toBe('failed')
    db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      retryOf: dispatch.id,
      startOptions: { agent: 'codex' }
    })

    expect(reconcileLifecycleMessage(db, message).action).toBe('failed')
    expect(db.inbox.getMessageById(message.id)).toMatchObject({
      subject: 'Migration failed',
      payload
    })
  })

  it('rejects mismatched opaque pane keys instead of treating them as legacy', () => {
    db = new OrchestrationDb(':memory:')
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'work' })
    const dispatch = createRootDispatch(db, task.id, 'term_owner', `tab_w:${LEAF_A}`)
    const message = db.messages.insertMessage({
      runId: 'run_legacy_local',
      from: 'term_reminted',
      to: 'term_coordinator',
      subject: 'Done',
      type: 'worker_done',
      payload: JSON.stringify({ taskId: task.id, dispatchId: dispatch.id, outcome: 'succeeded' }),
      senderPaneKey: 'tab_w:42'
    })

    expect(reconcileLifecycleMessage(db, message).action).toBe('rejected')
    expect(db.tasks.getTask(task.id)?.status).toBe('dispatched')
  })

  it('rejects worker_done from a foreign pane that claims the assignee handle', () => {
    db = new OrchestrationDb(':memory:')
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'work' })
    const dispatch = createRootDispatch(db, task.id, 'term_owner', `tab_w1:${LEAF_A}`)
    const message = db.messages.insertMessage({
      runId: 'run_legacy_local',
      from: 'term_owner',
      to: 'term_coordinator',
      subject: 'Done',
      type: 'worker_done',
      payload: JSON.stringify({ taskId: task.id, dispatchId: dispatch.id, outcome: 'succeeded' }),
      senderPaneKey: `tab_w2:${LEAF_B}`
    })

    expect(reconcileLifecycleMessage(db, message)).toMatchObject({
      action: 'rejected',
      code: 'sender_not_assignee',
      reason: expect.stringContaining('expected handle term_owner')
    })
    expect(db.tasks.getTask(task.id)?.status).toBe('dispatched')
    expect(db.inbox.getMessageById(message.id)).toMatchObject({
      type: 'worker_done',
      priority: 'high',
      subject: 'Rejected worker_done: Done',
      body: expect.stringContaining('Orca rejected this worker_done')
    })
    const persisted = db.inbox.getMessageById(message.id)
    expect(JSON.parse(persisted?.payload ?? '{}')).toMatchObject({
      taskId: task.id,
      dispatchId: dispatch.id,
      _orcaLifecycleRejection: { code: 'sender_not_assignee' }
    })
    const rereadLogs: string[] = []
    expect(
      persisted && reconcileLifecycleMessage(db, persisted, (line) => rereadLogs.push(line))
    ).toMatchObject({
      action: 'rejected',
      code: 'sender_not_assignee'
    })
    // Send-path conversion has no logger; coordinator reread must still surface rejection.
    expect(rereadLogs.some((line) => line.includes('worker_done rejected'))).toBe(true)
  })

  it('uses exact handle equality only for a legacy dispatch without a pane key', () => {
    db = new OrchestrationDb(':memory:')
    const acceptedTask = db.tasks.createTask({
      runId: 'run_legacy_local',
      spec: 'legacy work'
    })
    const acceptedDispatch = createRootDispatch(db, acceptedTask.id, 'term_legacy')
    const accepted = db.messages.insertMessage({
      runId: 'run_legacy_local',
      from: 'term_legacy',
      to: 'term_coordinator',
      subject: 'Done',
      type: 'worker_done',
      payload: JSON.stringify({
        taskId: acceptedTask.id,
        dispatchId: acceptedDispatch.id,
        outcome: 'succeeded'
      })
    })
    expect(reconcileLifecycleMessage(db, accepted).action).toBe('completed')

    const rejectedTask = db.tasks.createTask({
      runId: 'run_legacy_local',
      spec: 'other legacy work'
    })
    const rejectedDispatch = createRootDispatch(db, rejectedTask.id, 'term_other_legacy')
    const rejected = db.messages.insertMessage({
      runId: 'run_legacy_local',
      from: 'term_foreign',
      to: 'term_coordinator',
      subject: 'Done',
      type: 'worker_done',
      payload: JSON.stringify({
        taskId: rejectedTask.id,
        dispatchId: rejectedDispatch.id,
        outcome: 'succeeded'
      })
    })
    expect(reconcileLifecycleMessage(db, rejected)).toMatchObject({
      action: 'rejected',
      code: 'sender_not_assignee'
    })
    expect(db.tasks.getTask(rejectedTask.id)?.status).toBe('dispatched')
  })

  it('does not release a dependent when a foreign completion wins the arrival race', () => {
    db = new OrchestrationDb(':memory:')
    const parent = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'parent' })
    const child = db.tasks.createTask({
      runId: 'run_legacy_local',
      spec: 'child',
      deps: [parent.id]
    })
    const dispatch = createRootDispatch(db, parent.id, 'term_worker', `tab_w:${LEAF_A}`)
    const payload = JSON.stringify({
      taskId: parent.id,
      dispatchId: dispatch.id,
      outcome: 'succeeded'
    })

    const foreign = db.messages.insertMessage({
      runId: 'run_legacy_local',
      from: 'term_coordinator',
      to: 'term_coordinator',
      subject: 'Done',
      type: 'worker_done',
      payload,
      senderPaneKey: `tab_c:${LEAF_B}`
    })
    expect(reconcileLifecycleMessage(db, foreign)).toMatchObject({
      action: 'rejected',
      code: 'sender_not_assignee'
    })
    expect(db.tasks.getTask(child.id)?.status).toBe('pending')

    const owner = db.messages.insertMessage({
      runId: 'run_legacy_local',
      from: 'term_worker_reminted',
      to: 'term_coordinator',
      subject: 'Done',
      type: 'worker_done',
      payload,
      senderPaneKey: `tab_w_after:${LEAF_A}`
    })
    expect(reconcileLifecycleMessage(db, owner).action).toBe('completed')
    expect(db.tasks.getTask(child.id)?.status).toBe('ready')
  })

  it('does not let a foreign replay overwrite an authorized completion', () => {
    db = new OrchestrationDb(':memory:')
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'work' })
    const dispatch = createRootDispatch(db, task.id, 'term_worker', `tab_w:${LEAF_A}`)
    const payload = JSON.stringify({
      taskId: task.id,
      dispatchId: dispatch.id,
      outcome: 'succeeded'
    })
    const owner = db.messages.insertMessage({
      runId: 'run_legacy_local',
      from: 'term_worker',
      to: 'term_coordinator',
      subject: 'Done',
      type: 'worker_done',
      payload,
      senderPaneKey: `tab_w:${LEAF_A}`
    })
    expect(reconcileLifecycleMessage(db, owner).action).toBe('completed')
    const result = db.tasks.getTask(task.id)?.result

    const replay = db.messages.insertMessage({
      runId: 'run_legacy_local',
      from: 'term_foreign',
      to: 'term_coordinator',
      subject: 'Forged replay',
      type: 'worker_done',
      payload,
      senderPaneKey: `tab_f:${LEAF_B}`
    })
    expect(reconcileLifecycleMessage(db, replay)).toMatchObject({
      action: 'rejected',
      code: 'sender_not_assignee'
    })
    expect(db.tasks.getTask(task.id)?.result).toBe(result)
  })

  it('keeps a federated worker report the relay import settled when mail delivery rereads it', () => {
    db = new OrchestrationDb(':memory:')
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'remote work' })
    const started = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {},
      federation: {
        environmentId: 'environment-worker',
        environmentName: 'worker',
        peerFingerprint: 'peer-worker',
        protocolVersion: 3
      }
    })
    const dispatchId = started.dispatch.id
    expect(db.dispatches.getDispatchContextById(dispatchId)?.dispatched_at).toBeNull()
    const ready = db.federatedWorkerStarts.reconcileFederatedWorkerStart({
      dispatchId,
      state: 'ready',
      stage: 'remote_input_accepted',
      worktreeId: 'repo::remote',
      terminalHandle: 'term_remote'
    })
    expect(db.dispatches.getDispatchContextById(dispatchId)?.dispatched_at).toBe(ready.updated_at)
    const payload = JSON.stringify({ taskId: task.id, dispatchId, outcome: 'succeeded' })
    const imported = db.relayImports.importFederatedRelayItem({
      dispatchId,
      sequence: 1,
      message: {
        id: 'msg_relayed_done',
        runId: 'run_legacy_local',
        from: `dispatch:${dispatchId}`,
        to: 'run:run_legacy_local',
        subject: 'Done on the worker host',
        body: '',
        type: 'worker_done',
        priority: 'normal',
        payload
      },
      lifecycle: { kind: 'worker_report', taskId: task.id, outcome: 'succeeded', result: '{}' }
    })
    expect(db.tasks.getTask(task.id)?.status).toBe('completed')

    expect(reconcileLifecycleMessage(db, imported.message)).toEqual({ action: 'ignored' })
    expect(db.inbox.getMessageById('msg_relayed_done')).toMatchObject({
      type: 'worker_done',
      subject: 'Done on the worker host',
      payload
    })
  })
})
