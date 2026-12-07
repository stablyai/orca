import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type {
  AgentSendResult,
  AgentWaitResult
} from '../../../../shared/agent-conversations/agent-conversation-contracts'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { createOrchestrationRpcHarness } from '../../rpc/methods/orchestration/rpc-test-harness'
import { RpcDispatcher } from '../../rpc/dispatcher'
import type { RpcResponse } from '../../rpc/core'
import { AGENT_CONVERSATION_METHODS } from '../../rpc/methods/agent-conversations/agent-conversation-methods'
import { OrchestrationDbMaintenance } from './maintenance/orchestration-db-maintenance'
import {
  MAIN_CHECKPOINT_BACKSTOP_PAGES,
  type OrchestrationCheckpointThread
} from './maintenance/orchestration-checkpoint-thread'
import type { OrchestrationDb } from './orchestration-db'

const CHAT = testOrcaSessionId('6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f')
const ADDRESS = `orca_session_id:${CHAT}`
const REQUEST_A = '11111111-1111-4111-8111-111111111111'
const h = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined
let directory: string | undefined

type ColdRuntimeFields = {
  _orchestrationDb: OrchestrationDb | null
  orchestrationDbServicesStarted: boolean
  orchestrationDbMaintenance: { stop(): Promise<void> } | undefined
  orchestrationCheckpoints: OrchestrationCheckpointThread | undefined
  orchestrationDbPath: () => string
  stopQuestionReconciler?: () => void
}

function asColdRuntime(runtime: unknown): ColdRuntimeFields {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test accesses private fields of RuntimeOrchestrationDatabaseAccess on the real runtime instance.
  return runtime as ColdRuntimeFields
}

function unwrapResult<T>(response: RpcResponse): T {
  expect(response.ok).toBe(true)
  if (!response.ok) {
    throw new Error(`Expected ok RPC response, got ${JSON.stringify(response.error)}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: caller passes the RPC method's typed response payload.
  return response.result as T
}

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
  h.cleanup()
  if (directory) {
    rmSync(directory, { recursive: true, force: true })
    directory = undefined
  }
  vi.restoreAllMocks()
})

it('keeps OrchestrationDbMaintenance stopped across cold agent.send, chat callbacks, and agent.wait while preserving off-main WAL backstop', async () => {
  directory = mkdtempSync(join(tmpdir(), 'orca-receipt-db-'))
  const dbPath = join(directory, 'orchestration.sqlite')
  const current = await createQueuedMessageTestRig({ sessionId: CHAT })
  rig = current
  setStructuredAgentSessionHost(current.host)
  const { runtime } = h.setup(false, null, join(directory, 'unused.sqlite'))
  vi.spyOn(runtime.bots, 'list').mockReturnValue([])
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  const dispatcher = new RpcDispatcher({ runtime, methods: AGENT_CONVERSATION_METHODS })

  const coldRuntime = asColdRuntime(runtime)
  const origDb = coldRuntime._orchestrationDb
  const origStarted = coldRuntime.orchestrationDbServicesStarted
  coldRuntime._orchestrationDb = null
  coldRuntime.orchestrationDbServicesStarted = false
  vi.spyOn(coldRuntime, 'orchestrationDbPath').mockReturnValue(dbPath)
  const startSpy = vi.spyOn(OrchestrationDbMaintenance.prototype, 'start')

  try {
    const sendResult = unwrapResult<AgentSendResult>(
      await dispatcher.dispatch({
        id: 'req-send',
        authToken: 'test-token',
        method: 'agent.send',
        params: { id: ADDRESS, text: 'cold receipt send' },
        orchestrationRequestId: REQUEST_A
      })
    )
    expect(sendResult.status).toBe('accepted')
    if (sendResult.status !== 'accepted') {
      throw new Error(`Expected accepted send, got ${sendResult.status}`)
    }
    const sent = sendResult.receipt
    expect(sent.requestId).toBe(REQUEST_A)

    // Cold receipt-only open must not start OrchestrationDbMaintenance (no 5s WAL poll / 60s timer),
    // while keeping off-main WAL checkpointing armed at MAIN_CHECKPOINT_BACKSTOP_PAGES.
    expect(startSpy).not.toHaveBeenCalled()
    expect(coldRuntime.orchestrationDbMaintenance).toBeUndefined()
    expect(coldRuntime.orchestrationCheckpoints).toBeDefined()
    const receiptDb = runtime.getExistingOrchestrationDbForReceipts()
    expect(receiptDb).not.toBeNull()
    expect(Number(receiptDb!.db.pragma('wal_autocheckpoint', { simple: true }))).toBe(
      MAIN_CHECKPOINT_BACKSTOP_PAGES
    )

    // Real chat callbacks (ChatWorkerModelWait / 5s approval adoption) call getExistingOrchestrationDb()
    // and must NOT promote a receipt-only database with no orchestration state.
    expect(runtime.getExistingOrchestrationDb()).toBe(receiptDb)
    expect(startSpy).not.toHaveBeenCalled()
    expect(coldRuntime.orchestrationDbMaintenance).toBeUndefined()

    // Sustained receipt writes trigger write-driven checkpoint nudges without idle polling.
    const nudgeSpy = vi.spyOn(coldRuntime.orchestrationCheckpoints!, 'nudge')
    const caller = receiptDb!.getOrCreateLocalMutationCallerFingerprint()
    for (let i = 0; i < 64; i++) {
      const reqId = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
      receiptDb!.beginMutationReceipt({
        callerFingerprint: caller,
        requestId: reqId,
        method: 'agent.send',
        payloadHash: `hash-${i}`
      })
      receiptDb!.discardPendingMutationReceipt(caller, reqId)
    }
    expect(nudgeSpy.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(startSpy).not.toHaveBeenCalled()

    await eventually(async () =>
      expect((await current.submission(sent.chat.operationId))?.handedOverAt).toBeDefined()
    )
    await current.settleAccepted(sent.chat.operationId, 'cold-turn')

    // agent.wait reads the committed receipt without starting maintenance timers.
    const waitResult = unwrapResult<AgentWaitResult>(
      await dispatcher.dispatch({
        id: 'req-wait',
        authToken: 'test-token',
        method: 'agent.wait',
        params: { requestId: REQUEST_A, timeoutMs: 50 }
      })
    )
    expect(waitResult).toMatchObject({ requestId: REQUEST_A })
    expect(startSpy).not.toHaveBeenCalled()

    // Quit reclamation still runs via the shared checkpoint controller even while receipt-only.
    const reclaimSpy = vi
      .spyOn(coldRuntime.orchestrationCheckpoints!, 'reclaimFreePages')
      .mockResolvedValueOnce(undefined)
    const realPragma = receiptDb!.db.pragma.bind(receiptDb!.db)
    const pragmaSpy = vi
      .spyOn(receiptDb!.db, 'pragma')
      .mockImplementation((sql: string, opts?: { simple?: boolean }) =>
        sql === 'freelist_count' ? 2048 : realPragma(sql, opts)
      )
    const quitResult = await runtime.maintainOrchestrationDbForQuit(false)
    expect(quitResult.kind).toBe('reclaimed')
    expect(reclaimSpy).toHaveBeenCalledTimes(1)
    pragmaSpy.mockRestore()
    reclaimSpy.mockRestore()

    // Failure proof: a failed maintenance.start() during promotion does not wedge later promotion
    // or tear down the shared off-main checkpoint controller.
    startSpy.mockImplementationOnce(() => {
      throw new Error('injected maintenance start failure')
    })
    expect(() => runtime.getOrchestrationDb()).toThrow('injected maintenance start failure')
    expect(coldRuntime.orchestrationDbMaintenance).toBeUndefined()
    expect(Number(receiptDb!.db.pragma('wal_autocheckpoint', { simple: true }))).toBe(
      MAIN_CHECKPOINT_BACKSTOP_PAGES
    )

    // Full orchestration access promotes the same DB handle, enables idle WAL watch, and starts maintenance once.
    const enableWatchSpy = vi.spyOn(coldRuntime.orchestrationCheckpoints!, 'enableIdleWatch')
    const fullDb = runtime.getOrchestrationDb()
    expect(fullDb).toBe(receiptDb)
    expect(startSpy).toHaveBeenCalledTimes(2)
    expect(enableWatchSpy).toHaveBeenCalledTimes(1)
    expect(runtime.getOrchestrationDb()).toBe(fullDb)
    expect(startSpy).toHaveBeenCalledTimes(2)

    // A completed backfill marker alone must not promote after reset/restart.
    await coldRuntime.orchestrationDbMaintenance?.stop()
    coldRuntime.orchestrationDbMaintenance = undefined
    coldRuntime.orchestrationDbServicesStarted = false
    fullDb.db
      .prepare(
        `INSERT OR REPLACE INTO worker_dock_delegation_backfill_scan (id, next_rowid, cutoff, done)
         VALUES (1, 0, '2026-01-01T00:00:00.000Z', 1)`
      )
      .run()
    expect(runtime.getExistingOrchestrationDb()).toBe(fullDb)
    expect(startSpy).toHaveBeenCalledTimes(2)
    expect(coldRuntime.orchestrationDbServicesStarted).toBe(false)

    // Durable relay state (e.g. a cancel_owed remote_run_links row surviving reset) promotes via getExistingOrchestrationDb().
    fullDb.db
      .prepare(
        `INSERT INTO remote_run_links (conversation_id, run_id, environment_id, peer_fingerprint, home_fingerprint, state)
         VALUES ('conv_cancel', 'run_cancel', 'env_1', 'peer_fp', 'home_fp', 'cancel_owed')`
      )
      .run()
    expect(runtime.getExistingOrchestrationDb()).toBe(fullDb)
    expect(startSpy).toHaveBeenCalledTimes(3)
    expect(coldRuntime.orchestrationDbServicesStarted).toBe(true)
  } finally {
    coldRuntime.stopQuestionReconciler?.()
    await coldRuntime.orchestrationDbMaintenance?.stop()
    await coldRuntime.orchestrationCheckpoints?.stop()
    coldRuntime.orchestrationDbMaintenance = undefined
    coldRuntime.orchestrationCheckpoints = undefined
    const opened: OrchestrationDb | null = asColdRuntime(runtime)._orchestrationDb
    if (opened && opened !== origDb) {
      opened.close()
    }
    coldRuntime._orchestrationDb = origDb
    coldRuntime.orchestrationDbServicesStarted = origStarted
  }
})
