import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import Database from '../../../../../sqlite/sync-database'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { reconcileLifecycleMessage } from '../../../../orchestration/workers/lifecycle/lifecycle-reconciliation'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { sendPointToPointMessage } from './send-point-to-point'

const harness = createOrchestrationRpcHarness()
afterEach(() => harness.cleanup())

it.each([
  ['heartbeat', 'reserved marker'],
  ['worker_done', 'reserved marker'],
  ['escalation', 'other task'],
  ['decision_gate', 'other task'],
  ['heartbeat', 'other worker']
] as const)(
  'rolls back a refused %s (%s) when its dispatch notice cannot be stored',
  (type, refusal) => {
    const { db, runtime, activeRunId } = harness.setup()
    const task = db.createTask({ spec: 'worker task' })
    const other = db.createTask({ spec: 'other task' })
    const worker = createRootDispatch(db, task.id, 'term_worker')
    const to = `run:${activeRunId}`
    const payload = JSON.stringify({
      taskId: refusal === 'other task' ? other.id : task.id,
      dispatchId:
        refusal === 'other worker' ? createRootDispatch(db, other.id, 'term_other').id : worker.id,
      outcome: 'succeeded',
      ...(refusal === 'reserved marker' && {
        _orcaLifecycleRejection: { code: 'stale_dispatch', reason: 'Quoted report' }
      })
    })
    const send = () =>
      sendPointToPointMessage({
        db,
        runtime,
        from: 'term_worker',
        to,
        dispatchId: worker.id,
        messageRunId: activeRunId,
        senderPaneKey: undefined,
        legacyCoordinatorRunId: undefined,
        resolveProcessIncarnation: () => undefined,
        revalidateLegacyCoordinator: undefined,
        recordMutationReceipt: undefined,
        markWorkerDoneMutationEffectFree: undefined,
        takenByWaiter: false,
        sentSessionRequest: null,
        mutationReceiptKey: undefined,
        withSendWarnings: (receipt) => receipt,
        params: { type, subject: 'Report', body: 'Details', to, payload }
      })
    db.db.exec(`CREATE TEMP TRIGGER reject_dispatch_notice BEFORE INSERT ON messages
      WHEN NEW.from_handle = 'orca' AND NEW.type = 'status'
      BEGIN SELECT RAISE(ABORT, 'notice storage unavailable'); END`)
    expect(send).toThrow('notice storage unavailable')
    const retained = db.getAllMessagesForHandle(to)
    for (const report of retained) {
      reconcileLifecycleMessage(db, report)
    }
    expect(db.getDispatchContextById(worker.id)?.last_heartbeat_at).toBeNull()
    expect(retained).toEqual([])
    expect(db.getUnreadMessages(`dispatch:${worker.id}`)).toEqual([])
    db.db.exec('DROP TRIGGER reject_dispatch_notice')
    expect(send().receipt).toMatchObject({ lifecycle: { action: 'rejected' } })
    expect(db.getAllMessagesForHandle(to)).toHaveLength(1)
    expect(db.getUnreadMessages(`dispatch:${worker.id}`)).toHaveLength(1)
  }
)

it('rejects a heartbeat when the dispatch process changes after the first authorization read', () => {
  const { db, runtime, activeRunId } = harness.setup()
  const task = db.createTask({ spec: 'worker task' })
  const worker = createRootDispatch(
    db,
    task.id,
    'term_worker',
    undefined,
    undefined,
    'runtime_test:term_worker:1'
  )
  let reads = 0
  db.isDispatchProcessCurrent = () => {
    reads += 1
    return reads === 1
  }
  const to = `run:${activeRunId}`
  const sent = sendPointToPointMessage({
    db,
    runtime,
    from: 'term_worker',
    to,
    dispatchId: worker.id,
    messageRunId: activeRunId,
    senderPaneKey: undefined,
    legacyCoordinatorRunId: undefined,
    resolveProcessIncarnation: () => 'runtime_test:term_worker:1',
    revalidateLegacyCoordinator: undefined,
    recordMutationReceipt: undefined,
    markWorkerDoneMutationEffectFree: undefined,
    takenByWaiter: false,
    sentSessionRequest: null,
    mutationReceiptKey: undefined,
    withSendWarnings: (receipt) => receipt,
    params: {
      type: 'heartbeat',
      subject: 'Report',
      body: 'Details',
      to,
      payload: JSON.stringify({
        taskId: task.id,
        dispatchId: worker.id,
        outcome: 'succeeded'
      })
    }
  })
  expect(reads).toBe(2)
  expect(sent.receipt).toMatchObject({
    lifecycle: { action: 'rejected', code: 'worker_identity_changed' }
  })
  expect(db.getDispatchContextById(worker.id)?.last_heartbeat_at).toBeNull()
})

it('rolls back a heartbeat whose process changed when the rejection notice cannot be stored', () => {
  const { db, runtime, activeRunId } = harness.setup()
  const task = db.createTask({ spec: 'worker task' })
  const worker = createRootDispatch(
    db,
    task.id,
    'term_worker',
    undefined,
    undefined,
    'runtime_test:term_worker:1'
  )
  let reads = 0
  db.isDispatchProcessCurrent = () => {
    reads += 1
    return reads === 1
  }
  const to = `run:${activeRunId}`
  const send = () =>
    sendPointToPointMessage({
      db,
      runtime,
      from: 'term_worker',
      to,
      dispatchId: worker.id,
      messageRunId: activeRunId,
      senderPaneKey: undefined,
      legacyCoordinatorRunId: undefined,
      resolveProcessIncarnation: () => 'runtime_test:term_worker:1',
      revalidateLegacyCoordinator: undefined,
      recordMutationReceipt: undefined,
      markWorkerDoneMutationEffectFree: undefined,
      takenByWaiter: false,
      sentSessionRequest: null,
      mutationReceiptKey: undefined,
      withSendWarnings: (receipt) => receipt,
      params: {
        type: 'heartbeat',
        subject: 'Report',
        body: 'Details',
        to,
        payload: JSON.stringify({
          taskId: task.id,
          dispatchId: worker.id,
          outcome: 'succeeded'
        })
      }
    })
  db.db.exec(`CREATE TEMP TRIGGER reject_changed_process_notice BEFORE INSERT ON messages
    WHEN NEW.from_handle = 'orca' AND NEW.type = 'status'
    BEGIN SELECT RAISE(ABORT, 'notice storage unavailable'); END`)
  expect(send).toThrow('notice storage unavailable')
  expect(db.getAllMessagesForHandle(to)).toEqual([])
  expect(db.getDispatchContextById(worker.id)?.last_heartbeat_at).toBeNull()
  expect(db.getUnreadMessages(`dispatch:${worker.id}`)).toEqual([])
})

it.each(['decision_gate', 'escalation'] as const)(
  'holds the write lock from worker verification through admission of %s',
  async (type) => {
    const directory = mkdtempSync(join(tmpdir(), 'orca-admission-'))
    const path = join(directory, 'orchestration.db')
    const { db, runtime, ctx, activeRunId } = harness.setup(true, null, path)
    const peer = new Database(path, { timeout: 0 })
    try {
      const pane = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
      const task = db.createTask({ spec: 'Worker request' })
      createRootDispatch(db, task.id, 'term_worker', pane, undefined, 'runtime_test:term_worker:1')
      vi.mocked(runtime.getTerminalPaneKey).mockImplementation((handle) =>
        handle === 'term_worker' ? pane : null
      )
      const probeWriter = () => {
        try {
          peer.exec('BEGIN IMMEDIATE; ROLLBACK')
          return 'available'
        } catch (error) {
          expect(String(error)).toMatch(/busy|locked/i)
          return 'locked'
        }
      }
      const observations: { verification?: string; insertion?: string } = {}
      const verify = db.isDispatchProcessCurrent.bind(db)
      db.isDispatchProcessCurrent = (params) => {
        const current = verify(params)
        if (current) {
          observations.verification = probeWriter()
        }
        return current
      }
      const insert = db.insertMessage.bind(db)
      db.insertMessage = (message) => {
        if (message.type === type) {
          observations.insertion = probeWriter()
        }
        return insert(message)
      }
      const receipt = await harness.call(
        'orchestration.send',
        { type, from: 'term_worker', to: `run:${activeRunId}`, subject: 'Review', body: 'Details' },
        ctx
      )
      expect(receipt).toMatchObject({ message: { type } })
      expect(observations).toEqual({ verification: 'locked', insertion: 'locked' })
      expect(probeWriter()).toBe('available')
    } finally {
      peer.close()
      harness.cleanup()
      rmSync(directory, { recursive: true, force: true })
    }
  }
)
