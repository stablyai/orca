import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../methods/orchestration/rpc-test-harness'
import * as mailboxReceipts from '../methods/orchestration/messaging/mailbox-message-receipt'
import { createWorkerLifecycleEndpoint } from './worker-lifecycle-endpoint'

const PANE = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const BODY = 'Private instruction returned only while this worker still holds native custody.'
const CHECK = {
  type: 'request',
  id: 'check',
  operation: 'check',
  requestId: 'response-fence-check',
  waitMs: 0
} as const

describe('worker lifecycle recovered response custody', () => {
  const harness = createOrchestrationRpcHarness()
  afterEach(() => {
    harness.cleanup()
    vi.restoreAllMocks()
  })

  function setup() {
    const { db, runtime, activeRunId } = harness.setup()
    if (!activeRunId) {
      throw new Error('Missing test Run')
    }
    vi.mocked(runtime.getTerminalPaneKey).mockImplementation((handle) =>
      handle === 'term_worker' ? PANE : handle === 'term_coord' ? harness.coordinatorPaneKey : null
    )
    const task = db.createTask({ spec: 'Keep receipt recovery within native custody' })
    const started = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {},
      runtimeEpoch: runtime.getRuntimeId()
    })
    const binding = {
      taskId: task.id,
      dispatchId: started.dispatch.id,
      runId: activeRunId,
      terminalHandle: 'term_worker',
      paneKey: PANE,
      processIncarnation: 'runtime_test:term_worker:1',
      runtimeEpoch: runtime.getRuntimeId()
    }
    db.prepareStartingWorkerAuthority({
      dispatchId: binding.dispatchId,
      handle: binding.terminalHandle,
      paneKey: PANE,
      processIncarnation: binding.processIncarnation,
      worktreeId: 'repo::worker',
      effects: [],
      setupState: 'not_applicable',
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      terminalOwnership: 'created'
    })
    db.markWorkerDispatchReady(binding.dispatchId)
    let nativeActive = true
    const assertActive = () => {
      if (!nativeActive) {
        throw new Error('Native custody ended')
      }
    }
    const endpoint = createWorkerLifecycleEndpoint(runtime, binding, {
      assertAuthenticated: assertActive,
      assertActive
    })
    const mail = db.insertMessage({
      runId: activeRunId,
      from: 'term_coord',
      senderPaneKey: harness.coordinatorPaneKey,
      to: `dispatch:${binding.dispatchId}`,
      type: 'status',
      subject: 'Instruction',
      body: BODY
    })
    return {
      db,
      endpoint,
      mail,
      endNative: () => {
        nativeActive = false
      },
      receipts: () =>
        db.db
          .prepare(
            'SELECT caller_fingerprint, state, receipt FROM mutation_receipts WHERE request_id = ?'
          )
          .all(CHECK.requestId)
    }
  }

  it.each([false, true])(
    'returns a committed mailbox body only if custody survives the receipt read (revoked=%s)',
    async (revokeAfterRead) => {
      const fixture = setup()
      const reportItems = mailboxReceipts.withReportItems
      let responseFailedAfterCommit = false
      vi.spyOn(mailboxReceipts, 'withReportItems').mockImplementationOnce(async (...args) => {
        await reportItems(...args)
        expect(fixture.db.getMessageById(fixture.mail.id)?.read).toBe(1)
        expect(fixture.receipts()).toMatchObject([{ state: 'completed' }])
        responseFailedAfterCommit = true
        throw new Error('Response processing failed after the mailbox transaction committed')
      })
      let recoveredReceiptReads = 0
      const readReceipt = fixture.db.getMutationReceipt.bind(fixture.db)
      vi.spyOn(fixture.db, 'getMutationReceipt').mockImplementation((...args) => {
        const receipt = readReceipt(...args)
        // completeMutationReceipt also reads its row before the post-commit response failure.
        if (
          responseFailedAfterCommit &&
          args[1] === CHECK.requestId &&
          receipt?.state === 'completed'
        ) {
          recoveredReceiptReads += 1
          if (revokeAfterRead) {
            queueMicrotask(fixture.endNative)
          }
        }
        return receipt
      })

      const response = await fixture.endpoint.handle(CHECK, new AbortController().signal)
      expect(responseFailedAfterCommit).toBe(true)
      expect(recoveredReceiptReads).toBe(1)
      const saved = fixture.receipts()
      expect(saved).toMatchObject([
        { caller_fingerprint: expect.stringMatching(/^worker-lifecycle:/), state: 'completed' }
      ])
      expect(JSON.stringify(saved)).toContain(BODY)
      expect(fixture.db.getMessageById(fixture.mail.id)?.read).toBe(1)
      if (revokeAfterRead) {
        expect(response).toMatchObject({ ok: false, settlement: 'unknown', code: 'forbidden' })
        expect(JSON.stringify(response)).not.toContain(BODY)
        expect(
          await fixture.endpoint.handle(
            { type: 'request', id: 'receipt', operation: 'receipt', requestId: CHECK.requestId },
            new AbortController().signal
          )
        ).toMatchObject({ ok: false, code: 'forbidden' })
      } else {
        expect(response).toMatchObject({
          ok: true,
          state: 'completed',
          operation: 'check',
          messages: [{ id: fixture.mail.id, body: BODY }]
        })
      }
      expect(fixture.receipts()).toEqual(saved)
    }
  )
})
