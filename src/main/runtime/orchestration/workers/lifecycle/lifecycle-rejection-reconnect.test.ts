import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import { recordMessageSenderDispatch } from '../../db/messages/message-sender-dispatch'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { reconcileLifecycleMessage } from './lifecycle-reconciliation'

it('a reconnecting worker can read one rejection for its report after losing the send reply', () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-worker-rejection-'))
  const path = join(directory, 'orchestration.db')
  let db = new OrchestrationDb(path)
  try {
    const run = db.createRun({
      objective: 'test recovery',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: 'tab_coord:11111111-1111-4111-8111-111111111111'
    })
    const task = db.createTask({ runId: run.id, spec: 'work' })
    const dispatch = createRootDispatch(db, task.id, 'term_worker')
    const message = db.insertMessage({
      from: 'term_worker',
      to: `run:${run.id}`,
      type: 'worker_done',
      subject: 'Work stopped',
      payload: JSON.stringify({ taskId: task.id, dispatchId: dispatch.id }),
      runId: run.id,
      senderDispatchId: dispatch.id
    })
    expect(reconcileLifecycleMessage(db, message)).toMatchObject({
      action: 'rejected',
      code: 'invalid_outcome'
    })
    db.close()
    db = new OrchestrationDb(path)
    // The coordinator's reread of an already committed report may follow the lost reply, too.
    reconcileLifecycleMessage(db, db.getMessageById(message.id)!)
    const inbox = db.getUnreadMessages(`dispatch:${dispatch.id}`)
    expect(inbox).toMatchObject([
      {
        type: 'status',
        priority: 'high',
        run_id: run.id,
        body: expect.stringContaining('worker_done requires outcome')
      }
    ])
    expect(JSON.parse(inbox[0]!.payload!)).toMatchObject({
      rejectedMessageId: message.id,
      code: 'invalid_outcome'
    })
    expect(db.getTask(task.id)?.status).toBe('dispatched')
  } finally {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

it('a report without recorded sender ownership cannot direct rejection mail using a quoted dispatch', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const run = db.createRun({
      objective: 'test attribution',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: 'tab_coord:11111111-1111-4111-8111-111111111111'
    })
    const task = db.createTask({ runId: run.id, spec: 'work' })
    const dispatch = createRootDispatch(db, task.id, 'term_worker')
    const report = db.insertMessage({
      from: 'term_worker',
      to: `run:${run.id}`,
      subject: 'Old report',
      type: 'worker_done',
      runId: run.id,
      payload: JSON.stringify({ taskId: task.id, dispatchId: dispatch.id })
    })
    expect(reconcileLifecycleMessage(db, report).action).toBe('rejected')
    expect(db.getUnreadMessages(`dispatch:${dispatch.id}`)).toEqual([])
    expect(db.getUnreadMessages('term_worker')).toEqual([])
  } finally {
    db.close()
  }
})

it('records the real refusal once when a new report without a known sender quotes rejection metadata', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const message = db.insertMessage({
      from: 'term_legacy',
      to: 'term_coordinator',
      type: 'worker_done',
      priority: 'high',
      subject: 'Rejected worker_done: Quoted report',
      body: 'Orca rejected this worker_done: caller text',
      payload: JSON.stringify({ _orcaLifecycleRejection: { code: 'other', reason: 'caller text' } })
    })
    db.convertLifecycleMessageToRejection(message.id, 'invalid_outcome', 'Missing outcome.')
    const replayed = db.convertLifecycleMessageToRejection(
      message.id,
      'invalid_outcome',
      'Missing outcome.'
    )
    expect(replayed).toMatchObject({
      subject: 'Rejected worker_done: Rejected worker_done: Quoted report',
      body: 'Orca rejected this worker_done: Missing outcome.\n\nOriginal body:\nOrca rejected this worker_done: caller text'
    })
    expect(JSON.parse(replayed!.payload!)._orcaLifecycleRejection).toEqual({
      code: 'invalid_outcome',
      reason: 'Missing outcome.'
    })
  } finally {
    db.close()
  }
})

it.each(['decision_gate', 'escalation', 'worker_done', 'heartbeat'] as const)(
  'delivers the first rejection of a recorded %s even when the incoming report looks rejected',
  (type) => {
    const db = new OrchestrationDb(':memory:')
    try {
      const task = db.createTask({ runId: 'run_legacy_local', spec: 'work' })
      const dispatch = createRootDispatch(db, task.id, 'term_worker')
      const other = db.createTask({ runId: task.run_id, spec: 'other worker' })
      const otherDispatch = createRootDispatch(db, other.id, 'term_other')
      const message = db.insertMessage({
        from: 'term_worker',
        to: 'term_coordinator',
        runId: task.run_id,
        type,
        priority: 'high',
        subject: `Rejected ${type}: previous report`,
        body: `Orca rejected this ${type}: previous reason`,
        payload: JSON.stringify({
          taskId: other.id,
          dispatchId: otherDispatch.id,
          _orcaLifecycleRejection: { code: 'stale_dispatch', reason: 'previous reason' }
        })
      })
      expect(JSON.parse(message.payload!)).toEqual({
        taskId: other.id,
        dispatchId: otherDispatch.id
      })
      recordMessageSenderDispatch(db, message.id, dispatch.id)

      const report = type === 'worker_done' || type === 'heartbeat'
      if (report) {
        expect(reconcileLifecycleMessage(db, message)).toMatchObject({
          action: 'rejected',
          code: type === 'worker_done' ? 'invalid_outcome' : 'sender_not_assignee'
        })
      } else {
        expect(
          db.convertLifecycleMessageToRejection(message.id, 'sender_not_assignee', 'Wrong worker.')
        ).toMatchObject({ type: 'status' })
      }
      const originalRejection = db.getMessageById(message.id)
      expect(
        db.convertLifecycleMessageToRejection(message.id, 'stale_dispatch', 'Later reason.')
      ).toEqual(originalRejection)
      const notices = db.getUnreadMessages(`dispatch:${dispatch.id}`)
      expect(notices).toMatchObject([{ from_handle: 'orca', type: 'status', run_id: task.run_id }])
      expect(JSON.parse(notices[0]!.payload!)).toMatchObject({
        rejectedMessageId: message.id,
        code: type === 'worker_done' ? 'invalid_outcome' : 'sender_not_assignee'
      })
    } finally {
      db.close()
    }
  }
)

it('preserves a pre-upgrade rejection without attributing an unverified decision to Orca', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const task = db.createTask({ runId: 'run_legacy_local', spec: 'work' })
    const dispatch = createRootDispatch(db, task.id, 'term_worker')
    const report = db.insertMessage({
      from: 'term_worker',
      to: 'term_coordinator',
      runId: task.run_id,
      type: 'worker_done',
      subject: 'Interrupted',
      senderDispatchId: dispatch.id
    })
    // The pre-notice converter committed these fields on the original report alone.
    db.db
      .prepare(
        `UPDATE messages SET priority = 'high', subject = ?, body = ?, payload = ? WHERE id = ?`
      )
      .run(
        'Rejected worker_done: Interrupted',
        'Orca rejected this worker_done: Original reason.',
        JSON.stringify({
          _orcaLifecycleRejection: { code: 'process_changed', reason: 'Original reason.' }
        }),
        report.id
      )
    const historical = db.getMessageById(report.id)!
    expect(reconcileLifecycleMessage(db, historical)).toEqual({
      action: 'rejected',
      code: 'process_changed',
      reason: 'Original reason.'
    })
    reconcileLifecycleMessage(db, db.getMessageById(report.id)!)
    expect(db.getMessageById(report.id)).toEqual(historical)
    expect(db.getUnreadMessages(`dispatch:${dispatch.id}`)).toEqual([])
    db.convertLifecycleMessageToRejection(
      report.id,
      'sender_not_assignee',
      'Current verified refusal.'
    )
    const [notice] = db.getUnreadMessages(`dispatch:${dispatch.id}`)
    expect(JSON.parse(notice!.payload!)).toMatchObject({
      rejectedMessageId: report.id,
      code: 'sender_not_assignee',
      reason: 'Current verified refusal.'
    })
    expect(db.getMessageById(report.id)).toEqual(historical)
  } finally {
    db.close()
  }
})
