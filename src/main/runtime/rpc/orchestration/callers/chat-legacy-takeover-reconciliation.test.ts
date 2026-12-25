import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deriveAgentSessionCallerToken } from '../../../agent-session/environment/session-caller-token'
import { ORCHESTRATION_LEGACY_RUN_ID } from '../../../../../shared/orchestration/orchestration-rpc-contract'
import { LEGACY_CONTRACT_VERSION } from '../../../orchestration/db/contract-constants'
import { adoptLegacyRunIfNeeded } from '../../../orchestration/db/schema/adopt-legacy-run'
import { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import {
  ADDRESS_X,
  ADDRESS_Y,
  createSessionCallerHarness,
  orchestrationRequest,
  SESSION_X,
  SESSION_Y,
  WORKER_HANDLE,
  WORKER_PANE,
  type SessionCallerHarness
} from './session.test-fixture'

const hostRef = vi.hoisted((): { current: unknown } => ({ current: null }))
vi.mock(
  '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  () => ({
    getStructuredAgentSessionHost: () => hostRef.current,
    onStructuredAgentSessionHostChanged: () => () => {}
  })
)

const LEGACY_COORD_HANDLE = 'term_legacy_coord'
const LEGACY_COORD_PANE = 'tab_legacy:11111111-1111-4111-8111-111111111111'
const LEGACY_TASK_ID = 'task_legacy_1'
const LEGACY_DISPATCH_ID = 'dispatch_legacy_1'
const FIXED_TIME = '2026-10-18T12:00:00.000Z'
const sessionProof = (sessionId: string) => ({
  sessionCallerToken: deriveAgentSessionCallerToken(sessionId, 'spawn-owner')
})

function seedStrandedLegacyMail(
  db: OrchestrationDb,
  adoptedRunId: string,
  askId: string,
  doneId: string
): void {
  db.db
    .prepare(
      `INSERT INTO messages (
         id, run_id, delivery_contract, from_handle, to_handle, subject, body, type, read, created_at
       ) VALUES (?, ?, 'legacy_direct', ?, ?, 'Question', 'Need input', 'decision_gate', 0, ?)`
    )
    .run(askId, adoptedRunId, WORKER_HANDLE, LEGACY_COORD_HANDLE, FIXED_TIME)
  db.db
    .prepare(
      `INSERT INTO question_threads (message_id, run_id, dispatch_id, asker_handle, status)
       VALUES (?, ?, ?, ?, 'pending')`
    )
    .run(askId, adoptedRunId, LEGACY_DISPATCH_ID, WORKER_HANDLE)
  db.db
    .prepare(
      `INSERT INTO messages (
         id, run_id, delivery_contract, from_handle, to_handle, subject, body, type, read, created_at
       ) VALUES (?, ?, 'legacy_direct', ?, ?, 'Done', 'Completed', 'worker_done', 0, ?)`
    )
    .run(doneId, adoptedRunId, WORKER_HANDLE, LEGACY_COORD_HANDLE, FIXED_TIME)
}

function seedAdoptedRun(
  db: OrchestrationDb,
  options: { commitCoordinatorPrincipal?: boolean } = {}
): string {
  db.db
    .prepare(
      `INSERT INTO tasks (id, run_id, created_by_terminal_handle, spec, status, created_at)
       VALUES (?, ?, ?, 'Legacy task', 'dispatched', ?)`
    )
    .run(LEGACY_TASK_ID, ORCHESTRATION_LEGACY_RUN_ID, LEGACY_COORD_HANDLE, FIXED_TIME)
  db.db
    .prepare(
      `INSERT INTO dispatch_contexts (
         id, run_id, task_id, contract_version, assignee_handle, assignee_pane_key,
         process_incarnation, status, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'dispatched', ?)`
    )
    .run(
      LEGACY_DISPATCH_ID,
      ORCHESTRATION_LEGACY_RUN_ID,
      LEGACY_TASK_ID,
      LEGACY_CONTRACT_VERSION,
      WORKER_HANDLE,
      WORKER_PANE,
      'inc_worker_1',
      FIXED_TIME
    )
  adoptLegacyRunIfNeeded(db.db)
  const adoption = db.legacyPrincipals.getLegacyAdoption()
  if (!adoption) {
    throw new Error('Expected adopted legacy run')
  }
  if (options.commitCoordinatorPrincipal !== false) {
    db.legacyPrincipals.commitLegacyCompatibilityPrincipal({
      runId: adoption.adopted_run_id,
      role: 'coordinator',
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      terminalHandle: LEGACY_COORD_HANDLE,
      paneKey: LEGACY_COORD_PANE,
      launchTokenHash: 'legacy-coord-token',
      processIncarnation: 'inc_legacy_coord_1'
    })
  }
  return adoption.adopted_run_id
}

function seedReadActiveLegacyMail(db: OrchestrationDb, adoptedRunId: string, msgId: string): void {
  db.db
    .prepare(
      `INSERT INTO messages (
         id, run_id, delivery_contract, from_handle, to_handle, subject, body, type, read, created_at
       ) VALUES (?, ?, 'legacy_direct', ?, ?, 'Status', 'Active update', 'status', 1, ?)`
    )
    .run(msgId, adoptedRunId, WORKER_HANDLE, LEGACY_COORD_HANDLE, FIXED_TIME)
}

describe('legacy takeover mail reconciliation (#29997)', () => {
  let h: SessionCallerHarness

  beforeEach(() => {
    h = createSessionCallerHarness(hostRef, () => ({
      present: true,
      sessionIds: [SESSION_X, SESSION_Y]
    }))
  })

  afterEach(() => {
    h.close()
    vi.restoreAllMocks()
  })

  it('reconciles stranded legacy_direct asks and settled worker_done on reopen after a downgraded write', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-legacy-takeover-reopen-'))
    const dbPath = join(dir, 'orchestration.db')
    let firstDb: OrchestrationDb | null = null
    let reopenedDb: OrchestrationDb | null = null
    try {
      firstDb = new OrchestrationDb(dbPath)
      const adoptedRunId = seedAdoptedRun(firstDb)
      const coordPrincipal = firstDb.legacyPrincipals.getLegacyCoordinatorPrincipal(adoptedRunId)
      const workerPrincipal = firstDb.legacyPrincipals.commitLegacyCompatibilityPrincipal({
        runId: adoptedRunId,
        dispatchId: LEGACY_DISPATCH_ID,
        role: 'worker',
        hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
        terminalHandle: WORKER_HANDLE,
        paneKey: WORKER_PANE,
        launchTokenHash: 'worker-token',
        processIncarnation: 'inc_worker_1'
      })
      firstDb.runBindings.bindRun({
        runId: adoptedRunId,
        coordinatorHandle: null,
        coordinatorPaneKey: null,
        coordinatorOrcaSessionId: SESSION_X,
        takeoverLegacy: true
      })
      expect(firstDb.legacyPrincipals.getLegacyCoordinatorPrincipal(adoptedRunId)?.status).toBe(
        'revoked'
      )
      expect(firstDb.legacyPrincipals.getLegacyCoordinatorPrincipal(adoptedRunId)?.id).toBe(
        coordPrincipal?.id
      )

      // Simulate a downgraded runtime writing legacy_direct mail to the revoked retained handle.
      seedStrandedLegacyMail(firstDb, adoptedRunId, 'msg_downgraded_ask', 'msg_downgraded_done')
      firstDb.db
        .prepare(`UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?`)
        .run(LEGACY_DISPATCH_ID)
      firstDb.legacyReplies.insertLegacyOperationReceipt({
        principalId: workerPrincipal.principal.id,
        operationKey: 'op-downgraded-done',
        method: 'orchestration.report',
        payloadHash: 'hash-done',
        effectId: 'msg_downgraded_done',
        responseJson: JSON.stringify({ messageId: 'msg_downgraded_done' })
      })
      firstDb.close()
      firstDb = null

      reopenedDb = new OrchestrationDb(dbPath)
      for (const id of ['msg_downgraded_ask', 'msg_downgraded_done']) {
        expect(reopenedDb.inbox.getMessageById(id)).toMatchObject({
          to_handle: `run:${adoptedRunId}`,
          delivery_contract: 'current_delivery',
          read: 0,
          delivered_at: null
        })
      }
      const inbox = reopenedDb.inbox.getUnreadMessages(`run:${adoptedRunId}`)
      expect(inbox.map((msg) => msg.id)).toEqual(
        expect.arrayContaining(['msg_downgraded_ask', 'msg_downgraded_done'])
      )
    } finally {
      reopenedDb?.close()
      firstDb?.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reconciles stranded legacy_direct mail on same-chat --takeover-legacy retry without bumping consumer_generation', async () => {
    const adoptedRunId = seedAdoptedRun(h.db)
    const initialTakeover = await h.dispatch(
      orchestrationRequest(
        'orchestration.runUse',
        { id: adoptedRunId, takeoverLegacy: true },
        { sessionId: SESSION_X, evidence: sessionProof(SESSION_X) }
      )
    )
    expect(initialTakeover).toMatchObject({ ok: true })
    const generationAfterTakeover = h.db.runs.getRun(adoptedRunId)?.consumer_generation

    seedStrandedLegacyMail(h.db, adoptedRunId, 'msg_retry_ask', 'msg_retry_done')

    const retry = await h.dispatch(
      orchestrationRequest(
        'orchestration.runUse',
        { id: adoptedRunId, takeoverLegacy: true },
        { sessionId: SESSION_X, evidence: sessionProof(SESSION_X) }
      )
    )
    expect(retry).toMatchObject({ ok: true })
    expect(h.db.runs.getRun(adoptedRunId)?.consumer_generation).toBe(generationAfterTakeover)
    for (const id of ['msg_retry_ask', 'msg_retry_done']) {
      expect(h.db.inbox.getMessageById(id)).toMatchObject({
        to_handle: `run:${adoptedRunId}`,
        delivery_contract: 'current_delivery',
        read: 0,
        delivered_at: null
      })
    }
  })

  it('persists a revoked coordinator tombstone on uncommitted chat takeover after promoting read active mail', async () => {
    const adoptedRunId = seedAdoptedRun(h.db, { commitCoordinatorPrincipal: false })
    seedReadActiveLegacyMail(h.db, adoptedRunId, 'msg_read_active_takeover')

    const takeover = await h.dispatch(
      orchestrationRequest(
        'orchestration.runUse',
        { id: adoptedRunId, takeoverLegacy: true },
        { sessionId: SESSION_X, evidence: sessionProof(SESSION_X) }
      )
    )
    expect(takeover).toMatchObject({ ok: true })
    expect(h.db.inbox.getMessageById('msg_read_active_takeover')).toMatchObject({
      to_handle: `run:${adoptedRunId}`,
      delivery_contract: 'current_delivery',
      read: 0,
      delivered_at: null
    })
    expect(h.db.legacyPrincipals.getLegacyCoordinatorPrincipal(adoptedRunId)).toMatchObject({
      status: 'revoked',
      terminal_handle: LEGACY_COORD_HANDLE,
      pane_key: '',
      launch_token_hash: '',
      host_scope: ''
    })
    expect(h.db.legacyCandidates.isLegacyCoordinatorHandle(adoptedRunId, LEGACY_COORD_HANDLE)).toBe(
      true
    )
    expect(
      h.db.legacyCandidates.resolveLegacyCoordinatorCandidate({
        runId: adoptedRunId,
        terminalHandle: LEGACY_COORD_HANDLE,
        paneKey: LEGACY_COORD_PANE
      })
    ).toBeUndefined()

    vi.spyOn(h.runtime, 'verifyOrchestrationCompatibilityCaller').mockReturnValue({
      hostScope: { kind: 'local', hostId: 'local' },
      terminalHandle: LEGACY_COORD_HANDLE,
      paneKey: LEGACY_COORD_PANE,
      launchTokenHash: 'legacy-coord-token',
      processIncarnation: 'inc_legacy_coord_1'
    })
    const checkResult = await h.dispatch(
      orchestrationRequest(
        'orchestration.check',
        { terminal: LEGACY_COORD_HANDLE },
        { evidence: { terminalHandle: LEGACY_COORD_HANDLE, paneKey: LEGACY_COORD_PANE } }
      )
    )
    expect(checkResult).toMatchObject({ ok: false, error: { code: 'legacy_read_only' } })
    expect(h.db.legacyPrincipals.getLegacyCoordinatorPrincipal(adoptedRunId)?.status).toBe(
      'revoked'
    )
  })

  it('backfills a revoked coordinator tombstone on reopen after promoting read active mail', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-legacy-tombstone-reopen-'))
    const dbPath = join(dir, 'orchestration.db')
    let firstDb: OrchestrationDb | null = null
    let reopenedDb: OrchestrationDb | null = null
    try {
      firstDb = new OrchestrationDb(dbPath)
      const adoptedRunId = seedAdoptedRun(firstDb, { commitCoordinatorPrincipal: false })
      firstDb.db
        .prepare(
          `UPDATE runs
           SET coordinator_handle = NULL, coordinator_pane_key = NULL,
               coordinator_orca_session_id = ?, consumer_generation = 1
           WHERE id = ?`
        )
        .run(SESSION_X, adoptedRunId)
      seedReadActiveLegacyMail(firstDb, adoptedRunId, 'msg_read_active_reopen')
      firstDb.close()
      firstDb = null

      reopenedDb = new OrchestrationDb(dbPath)
      expect(reopenedDb.inbox.getMessageById('msg_read_active_reopen')).toMatchObject({
        to_handle: `run:${adoptedRunId}`,
        delivery_contract: 'current_delivery',
        read: 0,
        delivered_at: null
      })
      expect(reopenedDb.legacyPrincipals.getLegacyCoordinatorPrincipal(adoptedRunId)).toMatchObject(
        {
          status: 'revoked',
          terminal_handle: LEGACY_COORD_HANDLE
        }
      )
    } finally {
      reopenedDb?.close()
      firstDb?.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('excludes remembered coordinator aliases that later own an active Dispatch', async () => {
    const adoptedRunId = seedAdoptedRun(h.db)
    const takeover = await h.dispatch(
      orchestrationRequest(
        'orchestration.runUse',
        { id: adoptedRunId, takeoverLegacy: true },
        { sessionId: SESSION_X, evidence: sessionProof(SESSION_X) }
      )
    )
    expect(takeover).toMatchObject({ ok: true })

    const reassignedHandle = 'term_reassigned_worker'
    h.db.db
      .prepare(
        `INSERT INTO run_coordinator_handles (run_id, terminal_handle, first_bound_at)
         VALUES (?, ?, '2026-10-18 11:59:00')`
      )
      .run(adoptedRunId, reassignedHandle)
    h.db.db
      .prepare(
        `INSERT INTO dispatch_contexts (
           id, run_id, task_id, contract_version, assignee_handle, assignee_pane_key,
           process_incarnation, status, created_at
         ) VALUES ('dispatch_reassigned', ?, ?, ?, ?, 'tab_reassigned:22222222-2222-4222-8222-222222222222', 'inc_reassigned_1', 'dispatched', '2026-10-18T12:05:00.000Z')`
      )
      .run(adoptedRunId, LEGACY_TASK_ID, LEGACY_CONTRACT_VERSION, reassignedHandle)
    h.db.db
      .prepare(
        `INSERT INTO messages (
           id, run_id, delivery_contract, from_handle, to_handle, subject, body, type, read, created_at
         ) VALUES ('msg_reassigned_owner', ?, 'legacy_direct', ?, ?, 'Worker mail', 'Do not sweep', 'status', 0, '2026-10-18T12:06:00.000Z')`
      )
      .run(adoptedRunId, WORKER_HANDLE, reassignedHandle)

    expect(
      h.db.legacyCandidates.isLegacyCoordinatorDeliveryTarget(adoptedRunId, reassignedHandle)
    ).toBe(false)
    expect(h.db.legacyCoordinatorMail.reconcileTakenOverLegacyCoordinatorMail(adoptedRunId)).toBe(0)
    expect(h.db.inbox.getMessageById('msg_reassigned_owner')).toMatchObject({
      to_handle: reassignedHandle,
      delivery_contract: 'legacy_direct',
      read: 0
    })
  })

  it('excludes a revoked coordinator principal handle that later owns an active Dispatch', async () => {
    const adoptedRunId = seedAdoptedRun(h.db)
    const takeover = await h.dispatch(
      orchestrationRequest(
        'orchestration.runUse',
        { id: adoptedRunId, takeoverLegacy: true },
        { sessionId: SESSION_X, evidence: sessionProof(SESSION_X) }
      )
    )
    expect(takeover).toMatchObject({ ok: true })

    h.db.db
      .prepare(
        `INSERT INTO dispatch_contexts (
           id, run_id, task_id, contract_version, assignee_handle, assignee_pane_key,
           process_incarnation, status, created_at
         ) VALUES ('dispatch_reused_coord', ?, ?, ?, ?, ?, 'inc_reused_1', 'dispatched', '2026-10-18T12:05:00.000Z')`
      )
      .run(
        adoptedRunId,
        LEGACY_TASK_ID,
        LEGACY_CONTRACT_VERSION,
        LEGACY_COORD_HANDLE,
        LEGACY_COORD_PANE
      )
    h.db.db
      .prepare(
        `INSERT INTO messages (
           id, run_id, delivery_contract, from_handle, to_handle, subject, body, type, read, created_at
         ) VALUES ('msg_reused_coord_owner', ?, 'legacy_direct', ?, ?, 'Worker mail', 'Keep direct', 'status', 0, '2026-10-18T12:06:00.000Z')`
      )
      .run(adoptedRunId, WORKER_HANDLE, LEGACY_COORD_HANDLE)

    expect(
      h.db.legacyCandidates.isLegacyCoordinatorDeliveryTarget(adoptedRunId, LEGACY_COORD_HANDLE)
    ).toBe(false)
    expect(h.db.legacyCoordinatorMail.reconcileTakenOverLegacyCoordinatorMail(adoptedRunId)).toBe(0)
    expect(h.db.inbox.getMessageById('msg_reused_coord_owner')).toMatchObject({
      to_handle: LEGACY_COORD_HANDLE,
      delivery_contract: 'legacy_direct',
      read: 0
    })
  })

  it('preserves a mail-only uncommitted legacy coordinator handle on tombstone and routes worker_done after takeover', async () => {
    const mailOnlyHandle = 'term_mail_only_coord'
    h.db.db
      .prepare(
        `INSERT INTO tasks (id, run_id, created_by_terminal_handle, spec, status, created_at)
         VALUES (?, ?, NULL, 'Mail-only legacy task', 'dispatched', ?)`
      )
      .run(LEGACY_TASK_ID, ORCHESTRATION_LEGACY_RUN_ID, FIXED_TIME)
    h.db.db
      .prepare(
        `INSERT INTO dispatch_contexts (
           id, run_id, task_id, contract_version, assignee_handle, assignee_pane_key,
           creator_handle, process_incarnation, status, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, NULL, 'inc_worker_1', 'dispatched', ?)`
      )
      .run(
        LEGACY_DISPATCH_ID,
        ORCHESTRATION_LEGACY_RUN_ID,
        LEGACY_TASK_ID,
        LEGACY_CONTRACT_VERSION,
        WORKER_HANDLE,
        WORKER_PANE,
        FIXED_TIME
      )
    adoptLegacyRunIfNeeded(h.db.db)
    const adoptedRunId = h.db.legacyPrincipals.getLegacyAdoption()?.adopted_run_id
    if (!adoptedRunId) {
      throw new Error('Expected adopted legacy run')
    }
    // Unread legacy_direct message is the only evidence identifying the former coordinator handle.
    h.db.db
      .prepare(
        `INSERT INTO messages (
           id, run_id, delivery_contract, from_handle, to_handle, subject, body, type, read, created_at
         ) VALUES ('msg_only_evidence', ?, 'legacy_direct', ?, ?, 'Question', 'Ping', 'status', 0, ?)`
      )
      .run(adoptedRunId, WORKER_HANDLE, mailOnlyHandle, FIXED_TIME)

    const takeover = await h.dispatch(
      orchestrationRequest(
        'orchestration.runUse',
        { id: adoptedRunId, takeoverLegacy: true },
        { sessionId: SESSION_X, evidence: sessionProof(SESSION_X) }
      )
    )
    expect(takeover).toMatchObject({ ok: true })
    expect(h.db.inbox.getMessageById('msg_only_evidence')).toMatchObject({
      to_handle: `run:${adoptedRunId}`,
      delivery_contract: 'current_delivery',
      read: 0,
      delivered_at: null
    })
    expect(h.db.legacyPrincipals.getLegacyCoordinatorPrincipal(adoptedRunId)).toMatchObject({
      status: 'revoked',
      terminal_handle: mailOnlyHandle,
      pane_key: '',
      launch_token_hash: '',
      host_scope: ''
    })

    vi.spyOn(h.runtime, 'verifyOrchestrationCompatibilityCaller').mockImplementation((evidence) => {
      if (evidence?.terminalHandle === WORKER_HANDLE) {
        return {
          hostScope: { kind: 'local', hostId: 'local' },
          terminalHandle: WORKER_HANDLE,
          paneKey: WORKER_PANE,
          launchTokenHash: 'worker-token',
          processIncarnation: 'inc_worker_1'
        }
      }
      if (evidence?.terminalHandle === mailOnlyHandle) {
        return {
          hostScope: { kind: 'local', hostId: 'local' },
          terminalHandle: mailOnlyHandle,
          paneKey: LEGACY_COORD_PANE,
          launchTokenHash: 'mail-only-token',
          processIncarnation: 'inc_mail_only_1'
        }
      }
      return null
    })
    const workerDone = await h.dispatch(
      orchestrationRequest(
        'orchestration.send',
        {
          from: WORKER_HANDLE,
          to: mailOnlyHandle,
          type: 'worker_done',
          subject: 'Done',
          body: 'Finished',
          payload: JSON.stringify({
            dispatchId: LEGACY_DISPATCH_ID,
            taskId: LEGACY_TASK_ID,
            outcome: 'succeeded'
          })
        },
        { evidence: { terminalHandle: WORKER_HANDLE, paneKey: WORKER_PANE } }
      )
    )
    expect(workerDone).toMatchObject({
      ok: true,
      result: {
        message: {
          to_handle: `run:${adoptedRunId}`,
          delivery_contract: 'current_delivery',
          type: 'worker_done'
        }
      }
    })
    const checkResult = await h.dispatch(
      orchestrationRequest(
        'orchestration.check',
        { terminal: mailOnlyHandle },
        { evidence: { terminalHandle: mailOnlyHandle, paneKey: LEGACY_COORD_PANE } }
      )
    )
    expect(checkResult).toMatchObject({ ok: false, error: { code: 'legacy_read_only' } })
  })

  it('keeps the current coordinator accepting legacy replies during its active self-dispatch while blocking delegated workers', async () => {
    const adoptedRunId = seedAdoptedRun(h.db)
    const selfCoordHandle = 'term_self_coord'
    const selfCoordPane = 'tab_self:33333333-3333-4333-8333-333333333333'
    const delegatedWorkerHandle = 'term_delegated_worker'
    h.db.runBindings.bindRun({
      runId: adoptedRunId,
      coordinatorHandle: selfCoordHandle,
      coordinatorPaneKey: selfCoordPane,
      coordinatorOrcaSessionId: null,
      takeoverLegacy: true
    })
    h.db.db
      .prepare(
        `INSERT INTO tasks (id, run_id, created_by_terminal_handle, spec, status, created_at)
         VALUES ('task_self', ?, ?, 'Self task', 'dispatched', '2026-10-18T12:05:00.000Z'),
                ('task_delegated', ?, ?, 'Delegated task', 'dispatched', '2026-10-18T12:05:00.000Z')`
      )
      .run(adoptedRunId, selfCoordHandle, adoptedRunId, selfCoordHandle)
    h.db.db
      .prepare(
        `INSERT INTO dispatch_contexts (
           id, run_id, task_id, contract_version, assignee_handle, assignee_pane_key,
           creator_handle, process_incarnation, status, created_at
         ) VALUES ('dispatch_self', ?, 'task_self', ?, ?, ?, ?, 'inc_self_1', 'dispatched', '2026-10-18T12:05:00.000Z')`
      )
      .run(adoptedRunId, LEGACY_CONTRACT_VERSION, selfCoordHandle, selfCoordPane, selfCoordHandle)
    h.db.db
      .prepare(
        `INSERT INTO dispatch_contexts (
           id, run_id, task_id, contract_version, assignee_handle, assignee_pane_key,
           creator_handle, process_incarnation, status, created_at
         ) VALUES ('dispatch_delegated', ?, 'task_delegated', ?, ?, 'tab_del:44444444-4444-4444-8444-444444444444', ?, 'inc_del_1', 'dispatched', '2026-10-18T12:05:00.000Z')`
      )
      .run(adoptedRunId, LEGACY_CONTRACT_VERSION, delegatedWorkerHandle, selfCoordHandle)

    expect(
      h.db.legacyCandidates.isLegacyCoordinatorDeliveryTarget(adoptedRunId, selfCoordHandle)
    ).toBe(true)
    expect(
      h.db.legacyCandidates.isLegacyCoordinatorDeliveryTarget(adoptedRunId, delegatedWorkerHandle)
    ).toBe(false)

    vi.spyOn(h.runtime, 'verifyOrchestrationCompatibilityCaller').mockReturnValue({
      hostScope: { kind: 'local', hostId: 'local' },
      terminalHandle: WORKER_HANDLE,
      paneKey: WORKER_PANE,
      launchTokenHash: 'worker-token',
      processIncarnation: 'inc_worker_1'
    })
    const toSelfCoord = await h.dispatch(
      orchestrationRequest(
        'orchestration.send',
        {
          from: WORKER_HANDLE,
          to: selfCoordHandle,
          type: 'worker_done',
          subject: 'Done',
          body: 'Delivered to self-dispatched coordinator',
          payload: JSON.stringify({
            dispatchId: LEGACY_DISPATCH_ID,
            taskId: LEGACY_TASK_ID,
            outcome: 'succeeded'
          })
        },
        { evidence: { terminalHandle: WORKER_HANDLE, paneKey: WORKER_PANE } }
      )
    )
    expect(toSelfCoord).toMatchObject({
      ok: true,
      result: {
        message: {
          to_handle: `run:${adoptedRunId}`,
          delivery_contract: 'current_delivery',
          type: 'worker_done'
        }
      }
    })
    const toDelegated = await h.dispatch(
      orchestrationRequest(
        'orchestration.send',
        {
          from: WORKER_HANDLE,
          to: delegatedWorkerHandle,
          type: 'worker_done',
          subject: 'Done',
          body: 'Must fail',
          payload: JSON.stringify({
            dispatchId: LEGACY_DISPATCH_ID,
            taskId: LEGACY_TASK_ID,
            outcome: 'succeeded'
          })
        },
        { evidence: { terminalHandle: WORKER_HANDLE, paneKey: WORKER_PANE } }
      )
    )
    expect(toDelegated).toMatchObject({ ok: false, error: { code: 'request_mismatch' } })
  })

  it('blocks legacy coordinator delivery to a native-chat session address owned by an active delegated Dispatch', async () => {
    const adoptedRunId = seedAdoptedRun(h.db)
    const takeover = await h.dispatch(
      orchestrationRequest(
        'orchestration.runUse',
        { id: adoptedRunId, takeoverLegacy: true },
        { sessionId: SESSION_X, evidence: sessionProof(SESSION_X) }
      )
    )
    expect(takeover).toMatchObject({ ok: true })
    expect(h.db.legacyCandidates.isLegacyCoordinatorDeliveryTarget(adoptedRunId, ADDRESS_X)).toBe(
      true
    )

    h.db.db
      .prepare(
        `INSERT INTO tasks (id, run_id, created_by_terminal_handle, spec, status, created_at)
         VALUES ('task_native_self', ?, ?, 'Native self task', 'dispatched', '2026-10-18T12:05:00.000Z'),
                ('task_native_delegated', ?, ?, 'Native delegated task', 'dispatched', '2026-10-18T12:06:00.000Z'),
                ('task_native_worker', ?, ?, 'Native worker task', 'dispatched', '2026-10-18T12:07:00.000Z')`
      )
      .run(adoptedRunId, ADDRESS_X, adoptedRunId, LEGACY_COORD_HANDLE, adoptedRunId, ADDRESS_X)
    h.db.db
      .prepare(
        `INSERT INTO dispatch_contexts (
           id, run_id, task_id, contract_version, assignee_handle, assignee_orca_session_id,
           creator_handle, process_incarnation, status, created_at
         ) VALUES ('dispatch_native_self', ?, 'task_native_self', ?, NULL, ?, ?, 'inc_native_self_1', 'dispatched', '2026-10-18T12:05:00.000Z')`
      )
      .run(adoptedRunId, LEGACY_CONTRACT_VERSION, SESSION_X, ADDRESS_X)
    h.db.db
      .prepare(
        `INSERT INTO dispatch_contexts (
           id, run_id, task_id, contract_version, assignee_handle, assignee_orca_session_id,
           creator_handle, process_incarnation, status, created_at
         ) VALUES ('dispatch_native_worker', ?, 'task_native_worker', ?, NULL, ?, ?, 'inc_native_worker_1', 'dispatched', '2026-10-18T12:07:00.000Z')`
      )
      .run(adoptedRunId, LEGACY_CONTRACT_VERSION, SESSION_Y, ADDRESS_X)

    expect(h.db.legacyCandidates.isLegacyCoordinatorDeliveryTarget(adoptedRunId, ADDRESS_X)).toBe(
      true
    )
    expect(h.db.legacyCandidates.isLegacyCoordinatorDeliveryTarget(adoptedRunId, ADDRESS_Y)).toBe(
      false
    )

    h.db.db
      .prepare(
        `INSERT INTO dispatch_contexts (
           id, run_id, task_id, contract_version, assignee_handle, assignee_orca_session_id,
           creator_handle, process_incarnation, status, created_at
         ) VALUES ('dispatch_native_delegated', ?, 'task_native_delegated', ?, NULL, ?, ?, 'inc_native_del_1', 'dispatched', '2026-10-18T12:06:00.000Z')`
      )
      .run(adoptedRunId, LEGACY_CONTRACT_VERSION, SESSION_X, LEGACY_COORD_HANDLE)

    expect(h.db.legacyCandidates.isLegacyCoordinatorDeliveryTarget(adoptedRunId, ADDRESS_X)).toBe(
      false
    )

    vi.spyOn(h.runtime, 'verifyOrchestrationCompatibilityCaller').mockReturnValue({
      hostScope: { kind: 'local', hostId: 'local' },
      terminalHandle: WORKER_HANDLE,
      paneKey: WORKER_PANE,
      launchTokenHash: 'worker-token',
      processIncarnation: 'inc_worker_1'
    })
    const toDelegatedChat = await h.dispatch(
      orchestrationRequest(
        'orchestration.send',
        {
          from: WORKER_HANDLE,
          to: ADDRESS_X,
          type: 'worker_done',
          subject: 'Done',
          body: 'Must not route to active delegated native-chat worker',
          payload: JSON.stringify({
            dispatchId: LEGACY_DISPATCH_ID,
            taskId: LEGACY_TASK_ID,
            outcome: 'succeeded'
          })
        },
        { evidence: { terminalHandle: WORKER_HANDLE, paneKey: WORKER_PANE } }
      )
    )
    expect(toDelegatedChat).toMatchObject({ ok: false, error: { code: 'request_mismatch' } })
  })
})
