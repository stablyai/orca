import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  ORCHESTRATION_CONTRACT_VERSION,
  ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION
} from '../../../../../shared/orchestration/orchestration-runtime-capabilities'

import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import '../../../orchestration/db/messages/mailbox-routing-page'
import '../../../orchestration/db/dispatch-row-writer'
import '../../../orchestration/db/attempt-outcome-projection'
import { MUTATION_RECEIPT_MAX_ROWS } from '../../../orchestration/db/mutation-receipts/mutation-receipt-capacity'

import type { RpcRequest, RpcResponse } from '../../core'

import { readInboxReply } from '../../../orchestration/db/messages/inbox-reply-read'
import { RpcDispatcher } from '../../dispatcher'

import { ORCHESTRATION_METHODS } from '../../methods/orchestration/orchestration'

import { createOrchestrationRpcHarness } from '../../methods/orchestration/rpc-test-harness'
import { isRecord } from '#shared/validation/record'

const WORKER_PANE_KEY = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

function receiptCount(db: OrchestrationDb): number {
  const row: unknown = db.db.prepare('SELECT receipt_count FROM mutation_receipt_ledger').get()
  if (!isRecord(row) || typeof row.receipt_count !== 'number') {
    throw new Error('mutation receipt ledger row missing')
  }
  return row.receipt_count
}

function sentMessageId(response: RpcResponse): string {
  const message = response.ok && isRecord(response.result) ? response.result.message : undefined
  if (!isRecord(message) || typeof message.id !== 'string') {
    throw new Error('worker_done response carried no message id')
  }
  return message.id
}

/** Leaves exactly one free receipt slot, held by unresolved operations of another caller. */
function fillLedgerToOneFreeSlot(db: OrchestrationDb): void {
  db.db
    .prepare(
      `WITH RECURSIVE receipt_numbers(value) AS (
         VALUES (1)
         UNION ALL
         SELECT value + 1 FROM receipt_numbers WHERE value < ?
       )
       INSERT INTO mutation_receipts (
         caller_fingerprint, request_id, method, payload_hash, state
       )
       SELECT 'other-caller', printf('pending_%05d', value), 'orchestration.send',
              printf('hash_%05d', value), 'pending'
       FROM receipt_numbers`
    )
    .run(MUTATION_RECEIPT_MAX_ROWS - 1 - receiptCount(db))
  expect(receiptCount(db)).toBe(MUTATION_RECEIPT_MAX_ROWS - 1)
}

describe('worker_done retry after a possibly delivered timeout', () => {
  const harness = createOrchestrationRpcHarness()

  afterEach(() => {
    harness.cleanup()
  })

  function setupWorker() {
    const { db, runtime, activeRunId } = harness.setup()
    if (!activeRunId) {
      throw new Error('expected a bound coordinator run')
    }
    vi.mocked(runtime.parts.records.getTerminalPaneKey).mockImplementation((handle) =>
      handle === 'term_worker'
        ? WORKER_PANE_KEY
        : handle === 'term_coord'
          ? harness.coordinatorPaneKey
          : null
    )
    const task = db.tasks.createTask({ spec: 'Report once' })
    const started = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {}
    })
    db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: started.dispatch.id,
      handle: 'term_worker',
      paneKey: WORKER_PANE_KEY,
      processIncarnation: 'runtime_test:term_worker:1',
      worktreeId: 'repo::worker',
      effects: [],
      setupState: 'not_applicable'
    })
    db.workerDispatches.markWorkerDispatchReady(started.dispatch.id)
    const workerDone: RpcRequest = {
      id: 'rpc_worker_done',
      authToken: 'test-token',
      method: 'orchestration.send',
      params: {
        from: 'term_worker',
        subject: 'Done',
        type: 'worker_done',
        payload: JSON.stringify({
          taskId: task.id,
          dispatchId: started.dispatch.id,
          outcome: 'succeeded'
        })
      },
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: 'mutation_worker_done'
    }
    const dispatcher = new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })
    const workerMessages = () =>
      readInboxReply(db, { limit: 100 }).messages.filter(
        (message) => message.from_handle === 'term_worker'
      )
    return {
      db,
      runtime,
      activeRunId,
      taskId: task.id,
      dispatchId: started.dispatch.id,
      workerDone,
      dispatcher,
      workerMessages
    }
  }

  it('refuses a peer worker start without a retained receipt before creating a Task', async () => {
    const { dispatcher, db, activeRunId } = setupWorker()
    const adoptTaskId = 'task_123456abcdef'
    const request = {
      id: 'retry',
      authToken: '',
      method: 'orchestration.workerStart',
      params: {
        adoptTaskId,
        spec: 'recover only',
        agent: 'codex',
        worktree: 'id:repo::worktree'
      },
      orchestrationPeerRun: {
        runId: activeRunId,
        conversationId: 'peerconv_123456abcdef',
        label: 'home'
      },
      orchestrationRequestId: 'peer-start',
      orchestrationContractVersion: ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION
    }
    await expect(dispatcher.dispatch(request)).resolves.toMatchObject({
      ok: false,
      error: { code: 'mail_requires_server_pairing' }
    })
    const result = await dispatcher.dispatch(request, {
      clientKind: 'runtime',
      pairedDeviceId: 'paired',
      authenticatedCallerFingerprint: 'fp_home'
    })
    expect(result).toMatchObject({ ok: false, error: { code: 'retry_not_replayable' } })
    expect(db.tasks.getTask(adoptTaskId)).toBeUndefined()
  })

  it('replays the original report when the receipt is still retained', async () => {
    const { db, taskId, dispatchId, workerDone, dispatcher, workerMessages } = setupWorker()

    // The first attempt commits, but its reply never reaches the CLI.
    const original = await dispatcher.dispatch(workerDone)
    expect(original).toMatchObject({ ok: true })
    const originalMessageId = sentMessageId(original)

    const retried = await dispatcher.dispatch({
      ...workerDone,
      id: 'rpc_worker_done_retry',
      orchestrationContractVersion: ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION
    })

    expect(retried).toMatchObject({
      ok: true,
      result: {
        message: { id: originalMessageId },
        mutation: { requestId: 'mutation_worker_done', replayed: true }
      }
    })
    expect(workerMessages()).toHaveLength(1)
    expect(db.tasks.getTask(taskId)?.status).toBe('completed')
    expect(db.dispatches.getDispatchContextById(dispatchId)?.status).toBe('completed')
  })

  it('refuses, without writing again, a retry whose receipt was evicted at capacity', async () => {
    const { db, activeRunId, taskId, dispatchId, workerDone, dispatcher, workerMessages } =
      setupWorker()
    const callerFingerprint = db.mutationReceipts.getOrCreateLocalMutationCallerFingerprint()
    fillLedgerToOneFreeSlot(db)

    // The report takes the last slot and commits; its successful reply is lost.
    const original = await dispatcher.dispatch(workerDone)
    expect(original).toMatchObject({ ok: true })
    const originalMessageId = sentMessageId(original)
    expect(
      db.mutationReceipts.getMutationReceipt(callerFingerprint, 'mutation_worker_done')?.state
    ).toBe('completed')

    // A competing keyed mutation evicts the only completed receipt to make room.
    const competing = await dispatcher.dispatch({
      id: 'rpc_competing',
      authToken: 'test-token',
      method: 'orchestration.taskCreate',
      params: { spec: 'Competing work', run: activeRunId, callerTerminalHandle: 'term_coord' },
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationRequestId: 'mutation_competing'
    })
    expect(competing).toMatchObject({ ok: true })
    expect(
      db.mutationReceipts.getMutationReceipt(callerFingerprint, 'mutation_worker_done')
    ).toBeUndefined()
    const ledgerBeforeRetry = receiptCount(db)

    const retried = await dispatcher.dispatch({
      ...workerDone,
      id: 'rpc_worker_done_retry',
      orchestrationContractVersion: ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION
    })

    expect(retried).toMatchObject({
      ok: false,
      error: { code: 'retry_not_replayable', data: { reason: 'receipt_absent' } }
    })
    const messages = workerMessages()
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({ id: originalMessageId, type: 'worker_done' })
    expect(db.tasks.getTask(taskId)?.status).toBe('completed')
    expect(db.dispatches.getDispatchContextById(dispatchId)?.status).toBe('completed')
    expect(
      db.mutationReceipts.getMutationReceipt(callerFingerprint, 'mutation_worker_done')
    ).toBeUndefined()
    expect(receiptCount(db)).toBe(ledgerBeforeRetry)
  })
})
