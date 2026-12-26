import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_LEGACY_RUN_ID } from '../../../../../shared/orchestration/orchestration-rpc-contract'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES as CODES } from '../../../../../shared/orchestration/orchestration-session-caller-codes'
import { LEGACY_CONTRACT_VERSION } from '../../../orchestration/db/contract-constants'
import { adoptLegacyRunIfNeeded } from '../../../orchestration/db/schema/adopt-legacy-run'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { deriveAgentSessionCallerToken } from '../../../agent-session/environment/session-caller-token'
import { sessionCallerHoldsCurrentLiveLease } from './orchestration-session-caller'
import {
  ADDRESS_X,
  createSessionCallerHarness,
  orchestrationRequest,
  sessionRecord,
  SESSION_X,
  SESSION_Y,
  WORKER_HANDLE,
  WORKER_PANE,
  WORKSPACE_X,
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
const LEGACY_MSG_ID = 'msg_legacy_unread_1'
const FIXED_TIME = '2026-10-18T12:00:00.000Z'
const sessionProof = (sessionId: string, spawnToken = 'spawn-owner') => ({
  sessionCallerToken: deriveAgentSessionCallerToken(sessionId, spawnToken)
})

function seedAdoptedLegacyRun(
  h: SessionCallerHarness,
  options: { commitCoordinatorPrincipal?: boolean; mailOnlyCoordinator?: boolean } = {}
): string {
  h.db.db
    .prepare(
      `INSERT INTO tasks (id, run_id, created_by_terminal_handle, spec, status, created_at)
       VALUES (?, ?, ?, 'Legacy task', 'dispatched', ?)`
    )
    .run(
      LEGACY_TASK_ID,
      ORCHESTRATION_LEGACY_RUN_ID,
      options.mailOnlyCoordinator ? null : LEGACY_COORD_HANDLE,
      FIXED_TIME
    )
  h.db.db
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
  h.db.db
    .prepare(
      `INSERT INTO messages (
         id, run_id, delivery_contract, from_handle, to_handle, subject, body, type, read, created_at
       ) VALUES (?, ?, 'legacy_direct', ?, ?, 'Legacy status', 'Still running', 'status', 0, ?)`
    )
    .run(LEGACY_MSG_ID, ORCHESTRATION_LEGACY_RUN_ID, WORKER_HANDLE, LEGACY_COORD_HANDLE, FIXED_TIME)

  adoptLegacyRunIfNeeded(h.db.db)
  const adoption = h.db.legacyPrincipals.getLegacyAdoption()
  if (!adoption) {
    throw new Error('Expected adopted legacy run')
  }
  if (options.commitCoordinatorPrincipal) {
    h.db.legacyPrincipals.commitLegacyCompatibilityPrincipal({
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

describe('native-chat coordinator legacy Run takeover (#29997)', () => {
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

  it('requires --takeover-legacy, takes over from a live chat session, promotes mail, routes legacy worker_done, and fences the former coordinator', async () => {
    const adoptedRunId = seedAdoptedLegacyRun(h, { commitCoordinatorPrincipal: true })

    const withoutFlag = await h.dispatch(
      orchestrationRequest('orchestration.runUse', { id: adoptedRunId }, { sessionId: SESSION_X })
    )
    expect(withoutFlag).toMatchObject({
      ok: false,
      error: {
        code: 'consumer_fenced',
        data: {
          recoveryCommand: `orca orchestration run-use --id ${adoptedRunId} --takeover-legacy`
        }
      }
    })

    const takeover = await h.dispatch(
      orchestrationRequest(
        'orchestration.runUse',
        { id: adoptedRunId, takeoverLegacy: true },
        { sessionId: SESSION_X, evidence: sessionProof(SESSION_X) }
      )
    )
    expect(takeover).toMatchObject({
      ok: true,
      result: { run: { id: adoptedRunId, coordinator_handle: null } }
    })

    const bound = h.db.runs.getRun(adoptedRunId)
    expect(bound?.coordinator_handle).toBeNull()
    expect(bound?.coordinator_pane_key).toBeNull()
    expect(bound?.coordinator_orca_session_id).toBe(SESSION_X)
    expect(h.db.legacyPrincipals.getLegacyCoordinatorPrincipal(adoptedRunId)?.status).toBe(
      'revoked'
    )
    expect(h.db.dispatches.getDispatchContextById(LEGACY_DISPATCH_ID)).toMatchObject({
      run_id: adoptedRunId,
      status: 'dispatched',
      assignee_handle: WORKER_HANDLE
    })
    expect(h.db.inbox.getMessageById(LEGACY_MSG_ID)).toMatchObject({
      to_handle: `run:${adoptedRunId}`,
      delivery_contract: 'current_delivery',
      read: 0
    })

    const generationAfterTakeover = bound?.consumer_generation
    const retry = await h.dispatch(
      orchestrationRequest(
        'orchestration.runUse',
        { id: adoptedRunId, takeoverLegacy: true },
        { sessionId: SESSION_X, evidence: sessionProof(SESSION_X) }
      )
    )
    expect(retry).toMatchObject({ ok: true })
    expect(h.db.runs.getRun(adoptedRunId)?.consumer_generation).toBe(generationAfterTakeover)

    const verifySpy = vi.spyOn(h.runtime, 'verifyOrchestrationCompatibilityCaller')
    verifySpy.mockImplementation((evidence) => {
      if (evidence?.terminalHandle === WORKER_HANDLE) {
        return {
          hostScope: { kind: 'local', hostId: 'local' },
          terminalHandle: WORKER_HANDLE,
          paneKey: WORKER_PANE,
          launchTokenHash: 'worker-token',
          processIncarnation: 'inc_worker_1'
        }
      }
      if (evidence?.terminalHandle === LEGACY_COORD_HANDLE) {
        return {
          hostScope: { kind: 'local', hostId: 'local' },
          terminalHandle: LEGACY_COORD_HANDLE,
          paneKey: LEGACY_COORD_PANE,
          launchTokenHash: 'legacy-coord-token',
          processIncarnation: 'inc_legacy_coord_1'
        }
      }
      return null
    })

    const workerDone = await h.dispatch(
      orchestrationRequest(
        'orchestration.send',
        {
          from: WORKER_HANDLE,
          to: LEGACY_COORD_HANDLE,
          type: 'worker_done',
          subject: 'Finished legacy task',
          body: 'Done',
          payload: JSON.stringify({
            dispatchId: LEGACY_DISPATCH_ID,
            taskId: LEGACY_TASK_ID,
            outcome: 'succeeded'
          })
        },
        {
          evidence: {
            terminalHandle: WORKER_HANDLE,
            paneKey: WORKER_PANE
          }
        }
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

    const checked = await h.dispatch(
      orchestrationRequest(
        'orchestration.check',
        { terminal: ADDRESS_X, run: adoptedRunId, peek: true },
        { sessionId: SESSION_X }
      )
    )
    expect(checked).toMatchObject({ ok: true })
    const checkedMessages =
      checked.ok &&
      checked.result &&
      typeof checked.result === 'object' &&
      'messages' in checked.result &&
      Array.isArray(checked.result.messages)
        ? checked.result.messages
        : []
    expect(checkedMessages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: LEGACY_MSG_ID }),
        expect.objectContaining({ type: 'worker_done' })
      ])
    )

    const formerTaskCreate = await h.dispatch(
      orchestrationRequest(
        'orchestration.taskCreate',
        { callerTerminalHandle: LEGACY_COORD_HANDLE, spec: 'Should fail' },
        { evidence: { terminalHandle: LEGACY_COORD_HANDLE, paneKey: LEGACY_COORD_PANE } }
      )
    )
    expect(formerTaskCreate).toMatchObject({ ok: false, error: { code: 'legacy_read_only' } })

    const formerRunUse = await h.dispatch(
      orchestrationRequest(
        'orchestration.runUse',
        { id: adoptedRunId, from: LEGACY_COORD_HANDLE },
        { evidence: { terminalHandle: LEGACY_COORD_HANDLE, paneKey: LEGACY_COORD_PANE } }
      )
    )
    expect(formerRunUse).toMatchObject({ ok: false, error: { code: 'legacy_read_only' } })
  })

  it('fences an uncommitted former legacy terminal coordinator after a live chat takeover', async () => {
    const adoptedRunId = seedAdoptedLegacyRun(h, { commitCoordinatorPrincipal: false })
    expect(h.db.legacyCoordinatorMail.getUniqueLegacyCoordinatorHandle(adoptedRunId)).toBe(
      LEGACY_COORD_HANDLE
    )

    expect(
      await h.dispatch(
        orchestrationRequest(
          'orchestration.runUse',
          { id: adoptedRunId, takeoverLegacy: true },
          { sessionId: SESSION_X, evidence: sessionProof(SESSION_X) }
        )
      )
    ).toMatchObject({ ok: true })

    vi.spyOn(h.runtime, 'verifyOrchestrationCompatibilityCaller').mockReturnValue({
      hostScope: { kind: 'local', hostId: 'local' },
      terminalHandle: LEGACY_COORD_HANDLE,
      paneKey: LEGACY_COORD_PANE,
      launchTokenHash: 'legacy-coord-token',
      processIncarnation: 'inc_legacy_coord_1'
    })

    const formerTaskCreate = await h.dispatch(
      orchestrationRequest(
        'orchestration.taskCreate',
        { callerTerminalHandle: LEGACY_COORD_HANDLE, spec: 'Should fail' },
        { evidence: { terminalHandle: LEGACY_COORD_HANDLE, paneKey: LEGACY_COORD_PANE } }
      )
    )
    expect(formerTaskCreate).toMatchObject({ ok: false, error: { code: 'legacy_read_only' } })
  })

  it('rejects released, recovering, remote, spoofed, and unattested callers with zero effects', async () => {
    const adoptedRunId = seedAdoptedLegacyRun(h, { commitCoordinatorPrincipal: true })

    h.records.set(
      SESSION_X,
      sessionRecord(SESSION_X, {
        lease: {
          claimStatus: 'released',
          ownerProcess: null,
          handoffStage: null,
          unreconciled: false
        }
      })
    )
    const released = await h.dispatch(
      orchestrationRequest(
        'orchestration.runUse',
        { id: adoptedRunId, takeoverLegacy: true },
        { sessionId: SESSION_X, evidence: sessionProof(SESSION_X) }
      )
    )
    expect(released).toMatchObject({
      ok: false,
      error: { code: 'legacy_read_only', data: { effectsApplied: false } }
    })
    expect(h.db.runs.getRun(adoptedRunId)?.coordinator_orca_session_id).toBeNull()
    expect(h.db.legacyPrincipals.getLegacyCoordinatorPrincipal(adoptedRunId)?.status).toBe(
      'committed'
    )

    h.records.set(SESSION_X, sessionRecord(SESSION_X, { lease: { handoffStage: 'recovering' } }))
    const recovering = await h.dispatch(
      orchestrationRequest(
        'orchestration.runUse',
        { id: adoptedRunId, takeoverLegacy: true },
        { sessionId: SESSION_X }
      )
    )
    expect(recovering).toMatchObject({ ok: false, error: { code: CODES.notLive } })

    h.records.set(SESSION_X, sessionRecord(SESSION_X))
    const paired = await h.dispatchStreaming(
      orchestrationRequest(
        'orchestration.runUse',
        { id: adoptedRunId, takeoverLegacy: true },
        { sessionId: SESSION_X }
      ),
      'paired-device'
    )
    expect(paired).toMatchObject({ ok: false, error: { code: CODES.hostBoundary } })

    const sshEvidence = await h.dispatch(
      orchestrationRequest(
        'orchestration.runUse',
        { id: adoptedRunId, takeoverLegacy: true },
        {
          sessionId: SESSION_X,
          evidence: {
            host: {
              kind: 'ssh',
              targetId: 'ssh-1',
              connectionIncarnation: 'inc-1',
              attachmentId: 'att-1'
            }
          }
        }
      )
    )
    expect(sshEvidence).toMatchObject({ ok: false, error: { code: CODES.hostBoundary } })

    h.records.set(
      SESSION_Y,
      sessionRecord(SESSION_Y, {
        location: { executionHostId: 'ssh:ssh-1' }
      })
    )
    const sshRecord = await h.dispatch(
      orchestrationRequest(
        'orchestration.runUse',
        { id: adoptedRunId, takeoverLegacy: true },
        { sessionId: SESSION_Y }
      )
    )
    expect(sshRecord).toMatchObject({ ok: false, error: { code: CODES.hostBoundary } })

    const spoofed = await h.dispatch(
      orchestrationRequest(
        'orchestration.runUse',
        { id: adoptedRunId, from: 'term_other', takeoverLegacy: true },
        { sessionId: SESSION_X }
      )
    )
    expect(spoofed).toMatchObject({ ok: false, error: { code: 'consumer_fenced' } })

    vi.spyOn(h.runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === LEGACY_COORD_HANDLE
        ? LEGACY_COORD_PANE
        : handle === WORKER_HANDLE
          ? WORKER_PANE
          : null
    )
    vi.spyOn(h.runtime, 'verifyOrchestrationCompatibilityCaller').mockReturnValue(null)
    const unattested = await h.dispatch(
      orchestrationRequest(
        'orchestration.runUse',
        { id: adoptedRunId, from: LEGACY_COORD_HANDLE, takeoverLegacy: true },
        { evidence: { terminalHandle: LEGACY_COORD_HANDLE, paneKey: LEGACY_COORD_PANE } }
      )
    )
    expect(unattested).toMatchObject({ ok: false, error: { code: 'legacy_read_only' } })
    expect(h.db.runs.getRun(adoptedRunId)?.coordinator_orca_session_id).toBeNull()
    expect(h.db.legacyPrincipals.getLegacyCoordinatorPrincipal(adoptedRunId)?.status).toBe(
      'committed'
    )
  })

  it('rejects structured-worker sessions working an active Dispatch in the adopted Run or another Run', async () => {
    const adoptedRunId = seedAdoptedLegacyRun(h, { commitCoordinatorPrincipal: true })
    const ownWorkerHandle = mintStructuredWorkerHandle()
    const ownWorkerPane = mintStructuredWorkerPaneKey(SESSION_X)
    structuredWorkerIdentities.register({
      handle: ownWorkerHandle,
      sessionId: SESSION_X,
      agent: 'claude',
      paneKey: ownWorkerPane,
      processIncarnation: structuredWorkerProcessIncarnation(SESSION_X),
      worktreeId: WORKSPACE_X,
      hostScope: { kind: 'local', hostId: 'local' }
    })
    h.db.db
      .prepare(
        'UPDATE dispatch_contexts SET assignee_handle = ?, assignee_pane_key = ? WHERE id = ?'
      )
      .run(ownWorkerHandle, ownWorkerPane, LEGACY_DISPATCH_ID)

    const ownRunAttempt = await h.dispatch(
      orchestrationRequest(
        'orchestration.runUse',
        { id: adoptedRunId, takeoverLegacy: true },
        { sessionId: SESSION_X, evidence: sessionProof(SESSION_X) }
      )
    )
    expect(ownRunAttempt).toMatchObject({
      ok: false,
      error: { code: 'worker_cannot_coordinate_own_run', data: { effectsApplied: false } }
    })

    const otherRun = h.db.runs.createRun({
      objective: 'Other run',
      coordinatorHandle: 'term_other_coord',
      coordinatorPaneKey: 'tab_other:22222222-2222-4222-8222-222222222222'
    })
    h.db.db
      .prepare(
        `INSERT INTO tasks (id, run_id, spec, status, created_at)
         VALUES ('task_other', ?, 'Other task', 'dispatched', ?)`
      )
      .run(otherRun.id, FIXED_TIME)
    const otherWorkerHandle = mintStructuredWorkerHandle()
    const otherWorkerPane = mintStructuredWorkerPaneKey(SESSION_Y)
    structuredWorkerIdentities.register({
      handle: otherWorkerHandle,
      sessionId: SESSION_Y,
      agent: 'claude',
      paneKey: otherWorkerPane,
      processIncarnation: structuredWorkerProcessIncarnation(SESSION_Y),
      worktreeId: WORKSPACE_X,
      hostScope: { kind: 'local', hostId: 'local' }
    })
    h.db.db
      .prepare(
        `INSERT INTO dispatch_contexts (
           id, run_id, task_id, assignee_handle, assignee_pane_key, status, created_at
         ) VALUES ('dispatch_other', ?, 'task_other', ?, ?, 'dispatched', ?)`
      )
      .run(otherRun.id, otherWorkerHandle, otherWorkerPane, FIXED_TIME)

    const otherRunAttempt = await h.dispatch(
      orchestrationRequest(
        'orchestration.runUse',
        { id: adoptedRunId, takeoverLegacy: true },
        { sessionId: SESSION_Y, evidence: sessionProof(SESSION_Y) }
      )
    )
    expect(otherRunAttempt).toMatchObject({
      ok: false,
      error: { code: 'worker_cannot_take_over_run', data: { effectsApplied: false } }
    })
    expect(h.db.legacyPrincipals.getLegacyCoordinatorPrincipal(adoptedRunId)?.status).toBe(
      'committed'
    )
  })

  it('rejects --takeover-legacy on an ordinary non-adopted Run from a live chat coordinator', async () => {
    const ordinaryRun = h.db.runs.createRun({
      objective: 'Ordinary run',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })

    const refused = await h.dispatch(
      orchestrationRequest(
        'orchestration.runUse',
        { id: ordinaryRun.id, takeoverLegacy: true },
        { sessionId: SESSION_X, evidence: sessionProof(SESSION_X) }
      )
    )
    expect(refused).toMatchObject({
      ok: false,
      error: {
        code: 'invalid_argument',
        message: 'Legacy takeover is only available for the automatically adopted Run.'
      }
    })
  })

  it('preserves mail-only retained coordinator handles across chat takeover so legacy ask and worker_done route to the Run while the handle stays fenced', async () => {
    const adoptedRunId = seedAdoptedLegacyRun(h, { mailOnlyCoordinator: true })
    expect(h.db.legacyCoordinatorMail.getUniqueLegacyCoordinatorHandle(adoptedRunId)).toBe(
      LEGACY_COORD_HANDLE
    )

    expect(
      await h.dispatch(
        orchestrationRequest(
          'orchestration.runUse',
          { id: adoptedRunId, takeoverLegacy: true },
          { sessionId: SESSION_X, evidence: sessionProof(SESSION_X) }
        )
      )
    ).toMatchObject({ ok: true })
    expect(h.db.inbox.getMessageById(LEGACY_MSG_ID)).toMatchObject({
      to_handle: `run:${adoptedRunId}`,
      delivery_contract: 'current_delivery',
      read: 0
    })
    expect(h.db.legacyCoordinatorMail.getUniqueLegacyCoordinatorHandle(adoptedRunId)).toBeNull()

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
      if (evidence?.terminalHandle === LEGACY_COORD_HANDLE) {
        return {
          hostScope: { kind: 'local', hostId: 'local' },
          terminalHandle: LEGACY_COORD_HANDLE,
          paneKey: LEGACY_COORD_PANE,
          launchTokenHash: 'legacy-coord-token',
          processIncarnation: 'inc_legacy_coord_1'
        }
      }
      return null
    })

    const ask = await h.dispatch(
      orchestrationRequest(
        'orchestration.ask',
        {
          from: WORKER_HANDLE,
          to: LEGACY_COORD_HANDLE,
          question: 'Need guidance?',
          compatibilityWindowsCommand: 'orca'
        },
        { evidence: { terminalHandle: WORKER_HANDLE, paneKey: WORKER_PANE } }
      )
    )
    expect(ask).toMatchObject({
      ok: true,
      result: { legacyCompatibility: { resumeRequired: true } }
    })
    const questionMessageId =
      ask.ok &&
      ask.result &&
      typeof ask.result === 'object' &&
      'messageId' in ask.result &&
      typeof ask.result.messageId === 'string'
        ? ask.result.messageId
        : ''
    expect(h.db.inbox.getMessageById(questionMessageId)).toMatchObject({
      to_handle: `run:${adoptedRunId}`,
      delivery_contract: 'current_delivery',
      type: 'question'
    })

    const workerDone = await h.dispatch(
      orchestrationRequest(
        'orchestration.send',
        {
          from: WORKER_HANDLE,
          to: LEGACY_COORD_HANDLE,
          type: 'worker_done',
          subject: 'Finished mail-only legacy task',
          body: 'Done',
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

    expect(
      h.db.legacyCandidates.resolveLegacyCoordinatorCandidate({
        runId: adoptedRunId,
        terminalHandle: LEGACY_COORD_HANDLE,
        paneKey: LEGACY_COORD_PANE
      })
    ).toBeUndefined()
  })

  it('keeps uncommitted former coordinators fenced and routes worker replies to the Run after takeover and unbind', async () => {
    const adoptedRunId = seedAdoptedLegacyRun(h, { commitCoordinatorPrincipal: false })

    expect(
      await h.dispatch(
        orchestrationRequest(
          'orchestration.runUse',
          { id: adoptedRunId, takeoverLegacy: true },
          { sessionId: SESSION_X, evidence: sessionProof(SESSION_X) }
        )
      )
    ).toMatchObject({ ok: true })

    const otherRun = h.db.runs.createRun({
      objective: 'Other run',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    expect(
      await h.dispatch(
        orchestrationRequest('orchestration.runUse', { id: otherRun.id }, { sessionId: SESSION_X })
      )
    ).toMatchObject({ ok: true })

    const unbound = h.db.runs.getRun(adoptedRunId)
    expect(unbound?.coordinator_handle).toBeNull()
    expect(unbound?.coordinator_pane_key).toBeNull()
    expect(unbound?.coordinator_orca_session_id).toBeNull()
    expect(unbound?.consumer_generation).toBeGreaterThan(0)

    expect(
      h.db.legacyCandidates.resolveLegacyCoordinatorCandidate({
        runId: adoptedRunId,
        terminalHandle: LEGACY_COORD_HANDLE,
        paneKey: LEGACY_COORD_PANE
      })
    ).toBeUndefined()
    expect(h.db.legacyPrincipals.getLegacyCoordinatorPrincipal(adoptedRunId)?.status).toBe(
      'revoked'
    )
    expect(() =>
      h.db.legacyPrincipals.commitLegacyCompatibilityPrincipal({
        runId: adoptedRunId,
        role: 'coordinator',
        hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
        terminalHandle: LEGACY_COORD_HANDLE,
        paneKey: LEGACY_COORD_PANE,
        launchTokenHash: 'legacy-coord-token',
        processIncarnation: 'inc_legacy_coord_1'
      })
    ).toThrow(/has been revoked/)

    expect(
      h.db.legacyCandidates.isLegacyCoordinatorDeliveryTarget(adoptedRunId, LEGACY_COORD_HANDLE)
    ).toBe(true)
    vi.spyOn(h.runtime, 'verifyOrchestrationCompatibilityCaller').mockReturnValue({
      hostScope: { kind: 'local', hostId: 'local' },
      terminalHandle: WORKER_HANDLE,
      paneKey: WORKER_PANE,
      launchTokenHash: 'worker-token',
      processIncarnation: 'inc_worker_1'
    })
    const workerDone = await h.dispatch(
      orchestrationRequest(
        'orchestration.send',
        {
          from: WORKER_HANDLE,
          to: LEGACY_COORD_HANDLE,
          type: 'worker_done',
          subject: 'Finished after unbind',
          body: 'Done',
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
  })

  it('rejects a chat takeover caller when its admitted live writer lease fence is released or superseded', () => {
    const initial = sessionRecord(SESSION_X)
    const admittedFence = initial.lease.runtimeFence
    const caller = {
      address: ADDRESS_X,
      terminalHandle: null,
      paneKey: null,
      orcaSessionId: SESSION_X,
      sessionId: SESSION_X,
      workspaceId: WORKSPACE_X,
      liveLeaseProof: { fence: admittedFence, spawnToken: 'spawn-owner' }
    }

    h.records.set(SESSION_X, initial)
    expect(sessionCallerHoldsCurrentLiveLease(caller)).toBe(true)

    h.records.set(
      SESSION_X,
      sessionRecord(SESSION_X, {
        lease: {
          claimStatus: 'released',
          ownerProcess: null,
          handoffStage: null,
          unreconciled: false
        }
      })
    )
    expect(sessionCallerHoldsCurrentLiveLease(caller)).toBe(false)

    h.records.set(
      SESSION_X,
      sessionRecord(SESSION_X, {
        lease: { runtimeFence: admittedFence + 1 }
      })
    )
    expect(sessionCallerHoldsCurrentLiveLease(caller)).toBe(false)
  })

  it('rejects --takeover-legacy without a matching live owner caller token', async () => {
    const adoptedRunId = seedAdoptedLegacyRun(h, { commitCoordinatorPrincipal: true })
    const badEvidence = [
      undefined,
      { sessionCallerToken: 'forged-token' },
      sessionProof(SESSION_Y),
      sessionProof(SESSION_X, 'stale-spawn-token')
    ]
    for (const evidence of badEvidence) {
      const denied = await h.dispatch(
        orchestrationRequest(
          'orchestration.runUse',
          { id: adoptedRunId, takeoverLegacy: true },
          { sessionId: SESSION_X, ...(evidence ? { evidence } : {}) }
        )
      )
      expect(denied).toMatchObject({
        ok: false,
        error: { code: 'legacy_read_only', data: { effectsApplied: false } }
      })
    }
    expect(h.db.runs.getRun(adoptedRunId)?.coordinator_orca_session_id).toBeNull()
    expect(h.db.legacyPrincipals.getLegacyCoordinatorPrincipal(adoptedRunId)?.status).toBe(
      'committed'
    )
  })
})
