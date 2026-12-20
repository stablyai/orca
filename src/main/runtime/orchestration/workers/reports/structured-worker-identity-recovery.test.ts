import { afterEach, describe, expect, it, vi } from 'vitest'
import { isOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { agentSessionConversationView } from '../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { OrchestrationSessionCaller } from '../../addressing/orchestration-caller-identity'
import type { RunningStructuredSession } from '../../addressing/session-lineage/structured-session-lineage'
import { OrchestrationDb } from '../../db/orchestration-db'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { structuredWorkerOwned } from '../../terminal-authority/structured-sessions/structured-worker-custody'
import { structuredWorkerProcessIncarnation } from '../../terminal-authority/structured-sessions/structured-worker-incarnation'
import { createOrchestrationRpcHarness } from '../../../rpc/methods/orchestration/rpc-test-harness'
import { resolveWorkerReporterIdentity } from './reminted-worker-reporter'

const SESSION_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_SESSION_ID = '22222222-2222-4222-8222-222222222222'
const HANDLE = 'structworker_11111111-1111-4111-8111-111111111111'
const PANE_KEY = `chat:${SESSION_ID}:33333333-3333-4333-8333-333333333333`
const INCARNATION = structuredWorkerProcessIncarnation(SESSION_ID)

function seedResource(
  db: OrchestrationDb,
  params: {
    id: string
    dispatchId: string
    ownershipState: 'owned' | 'released'
    releaseState: 'not_requested' | 'released'
    updatedAt: string
  }
): void {
  db.db
    .prepare(
      `INSERT INTO worker_terminal_resources (
         id, origin_dispatch_id, owner_dispatch_id, prior_owner_dispatch_ids,
         terminal_handle, pane_key, process_incarnation, host_scope,
         ownership_state, release_state, created_at, updated_at
       ) VALUES (?, ?, ?, '[]', ?, ?, ?, 'local', ?, ?, ?, ?)`
    )
    .run(
      params.id,
      params.dispatchId,
      params.dispatchId,
      HANDLE,
      PANE_KEY,
      INCARNATION,
      params.ownershipState,
      params.releaseState,
      params.updatedAt,
      params.updatedAt
    )
}

function seedActiveDispatch(db: OrchestrationDb): string {
  const run = db.createRun({
    objective: 'structured worker recovery',
    coordinatorHandle: 'term_coord',
    coordinatorPaneKey: 'tab-coord:pane-coord'
  })
  const task = db.createTask({ runId: run.id, spec: 'finish work' })
  return createRootDispatch(db, task.id, HANDLE, PANE_KEY, undefined, INCARNATION).id
}

describe('structured worker identity recovery', () => {
  const dbs: OrchestrationDb[] = []

  afterEach(() => {
    for (const db of dbs.splice(0)) {
      db.close()
    }
  })

  it('prefers the active follow-up row over a released row on same-second ties and recovery bumps', () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)

    seedResource(db, {
      id: 'wtr_old_released',
      dispatchId: 'ctx_1',
      ownershipState: 'released',
      releaseState: 'released',
      updatedAt: '2026-12-19 07:00:00'
    })
    seedResource(db, {
      id: 'wtr_new_active',
      dispatchId: 'ctx_2',
      ownershipState: 'owned',
      releaseState: 'not_requested',
      updatedAt: '2026-12-19 07:00:00'
    })

    expect(db.getWorkerTerminalResourceByHandle(HANDLE)?.id).toBe('wtr_new_active')
    expect(db.getWorkerTerminalResourceByProcessIncarnation(INCARNATION)?.id).toBe('wtr_new_active')

    // Restart recovery bookkeeping can bump the prior released row's updated_at past the active row.
    db.recordWorkerTerminalRecoveryAttempt('wtr_old_released', 'ctx_1')
    expect(db.getWorkerTerminalResourceByHandle(HANDLE)?.id).toBe('wtr_new_active')
    expect(db.getWorkerTerminalResourceByProcessIncarnation(INCARNATION)?.id).toBe('wtr_new_active')

    // When every row is released in the same second, the newest row (highest rowid) wins.
    const releasedDb = new OrchestrationDb(':memory:')
    dbs.push(releasedDb)
    seedResource(releasedDb, {
      id: 'wtr_rel_1',
      dispatchId: 'ctx_a',
      ownershipState: 'released',
      releaseState: 'released',
      updatedAt: '2026-12-19 07:00:00'
    })
    seedResource(releasedDb, {
      id: 'wtr_rel_2',
      dispatchId: 'ctx_b',
      ownershipState: 'released',
      releaseState: 'released',
      updatedAt: '2026-12-19 07:00:00'
    })
    expect(releasedDb.getWorkerTerminalResourceByHandle(HANDLE)?.id).toBe('wtr_rel_2')
  })

  it('derives structured worker paneKey and processIncarnation from a verified sessionCaller', () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    const dispatchId = seedActiveDispatch(db)
    if (!isOrcaSessionId(SESSION_ID) || !isOrcaSessionId(OTHER_SESSION_ID)) {
      throw new Error('fixture session ids must be valid Orca session ids')
    }
    const runtime = {
      getTerminalPaneKey: () => null,
      getTerminalProcessIncarnation: () => null,
      resolveTerminalHandleByProcessIncarnation: () => null
    }
    const caller: OrchestrationSessionCaller = {
      address: HANDLE,
      terminalHandle: HANDLE,
      paneKey: PANE_KEY,
      orcaSessionId: SESSION_ID,
      sessionId: SESSION_ID,
      workspaceId: 'repo::/repo'
    }

    const reporter = resolveWorkerReporterIdentity(runtime, db, {
      from: HANDLE,
      authority: undefined,
      sessionCaller: caller,
      evidence: undefined
    })
    expect(reporter.paneKey).toBe(PANE_KEY)
    expect(reporter.processIncarnation()).toBe(INCARNATION)
    expect(
      db.isDispatchProcessCurrent({
        dispatchId,
        paneKey: reporter.paneKey,
        processIncarnation: reporter.processIncarnation()
      })
    ).toBe(true)

    const wrongCaller: OrchestrationSessionCaller = {
      ...caller,
      orcaSessionId: OTHER_SESSION_ID,
      sessionId: OTHER_SESSION_ID
    }
    const wrongReporter = resolveWorkerReporterIdentity(runtime, db, {
      from: HANDLE,
      authority: undefined,
      sessionCaller: wrongCaller,
      evidence: undefined
    })
    expect(
      db.isDispatchProcessCurrent({
        dispatchId,
        paneKey: wrongReporter.paneKey,
        processIncarnation: wrongReporter.processIncarnation()
      })
    ).toBe(false)
  })

  it('keeps a released structured worker owned while its chat stays open in the background', () => {
    const record = agentSessionConversationView({
      schemaVersion: 2,
      sessionId: SESSION_ID,
      provider: 'antigravity',
      accountHome: { variable: 'HOME', path: '/Users/test' },
      location: {
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        wslDistro: null,
        workspaceId: 'repo::/repo',
        workspaceKind: 'git-worktree'
      },
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      providerHandleChain: [],
      lease: {
        sessionId: SESSION_ID,
        runtimeKind: 'native',
        claimKeyId: 'claim-key-1',
        claimStatus: 'released',
        runtimeFence: 2,
        ownerProcess: null,
        reservedSpawnToken: null,
        provenHandleLinkId: null,
        handoffStage: null,
        handoffOperationId: null,
        leaseDeadlineAt: 0,
        lastRenewedAt: 0,
        deathEvidence: null,
        unreconciled: false
      }
    })
    const running: RunningStructuredSession = {
      sessionId: SESSION_ID,
      record,
      lineage: [SESSION_ID]
    }
    const readWithBackground = (inBackground: boolean) => ({
      getPersistedVisibleSessionTabIndex: () => ({ present: true, sessionIds: [] }),
      getSessionTabId: () => null,
      isSessionTabVisible: () => false,
      deps: {
        store: {
          isSessionInBackground: () => inBackground
        }
      }
    })

    // @ts-expect-error -- minimal host reader stub exercising only custody checks
    expect(structuredWorkerOwned(running, readWithBackground(true))).toBe(true)
    // @ts-expect-error -- minimal host reader stub exercising only custody checks
    expect(structuredWorkerOwned(running, readWithBackground(false))).toBe(false)
  })
})

describe('structured worker follow-up report subject preservation', () => {
  const harness = createOrchestrationRpcHarness()

  afterEach(() => {
    harness.cleanup()
    vi.restoreAllMocks()
  })

  function setupFollowUp() {
    if (!isOrcaSessionId(SESSION_ID)) {
      throw new Error('fixture session id must be a valid Orca session id')
    }
    const { db, runtime, ctx } = harness.setup()
    vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})
    const first = db.createTask({ spec: 'first assignment' })
    const firstDispatch = createRootDispatch(db, first.id, HANDLE, PANE_KEY, undefined, INCARNATION)
    db.completeDispatch(firstDispatch.id)
    const followUp = db.createTask({ spec: 'follow-up assignment' })
    const followUpDispatch = createRootDispatch(
      db,
      followUp.id,
      HANDLE,
      PANE_KEY,
      undefined,
      INCARNATION
    )
    db.db
      .prepare('UPDATE dispatch_contexts SET follow_up_of_dispatch_id = ? WHERE id = ?')
      .run(firstDispatch.id, followUpDispatch.id)
    const orchestrationCaller: OrchestrationSessionCaller = {
      address: HANDLE,
      terminalHandle: HANDLE,
      paneKey: PANE_KEY,
      orcaSessionId: SESSION_ID,
      sessionId: SESSION_ID,
      workspaceId: 'repo::/repo'
    }
    const send = (params: { type: string; subject: string; payload: string }) =>
      harness.call(
        'orchestration.send',
        { from: HANDLE, ...params },
        { ...ctx, orchestrationCaller }
      )
    const storedTaskId = (result: unknown): unknown => {
      const id =
        result &&
        typeof result === 'object' &&
        'message' in result &&
        result.message &&
        typeof result.message === 'object' &&
        'id' in result.message &&
        typeof result.message.id === 'string'
          ? result.message.id
          : undefined
      expect(typeof id).toBe('string')
      const stored: unknown = JSON.parse(db.getMessageById(id ?? '')?.payload ?? '{}')
      return stored && typeof stored === 'object' && 'taskId' in stored ? stored.taskId : undefined
    }
    return { db, first, followUp, followUpDispatch, send, storedTaskId }
  }

  it('refuses stale predecessor Task ID reports when Dispatch ID is omitted or names the active follow-up', async () => {
    const { db, first, followUp, followUpDispatch, send, storedTaskId } = setupFollowUp()

    // (a) Stale worker_done carrying predecessor Task ID with omitted Dispatch ID.
    const omittedDispatchReport = await send({
      type: 'worker_done',
      subject: 'Done',
      payload: JSON.stringify({ taskId: first.id, outcome: 'succeeded' })
    })
    expect(omittedDispatchReport).toMatchObject({
      lifecycle: { action: 'rejected', code: 'missing_dispatch_id' }
    })
    expect(omittedDispatchReport).not.toHaveProperty('warnings')
    expect(storedTaskId(omittedDispatchReport)).toBe(first.id)
    expect(db.getTask(followUp.id)?.status).toBe('dispatched')
    expect(db.getDispatchContextById(followUpDispatch.id)?.status).toBe('dispatched')

    // (a) Stale escalation carrying predecessor Task ID with omitted Dispatch ID.
    const omittedDispatchEscalation = await send({
      type: 'escalation',
      subject: 'Blocked',
      payload: JSON.stringify({ taskId: first.id })
    })
    expect(omittedDispatchEscalation).toMatchObject({
      lifecycle: { action: 'rejected', code: 'task_dispatch_mismatch' }
    })
    expect(omittedDispatchEscalation).not.toHaveProperty('warnings')
    expect(storedTaskId(omittedDispatchEscalation)).toBe(first.id)
    expect(db.getTask(followUp.id)?.status).toBe('dispatched')
    expect(db.getDispatchContextById(followUpDispatch.id)?.status).toBe('dispatched')

    // (b) Stale worker_done carrying predecessor Task ID with the active follow-up Dispatch ID.
    const mismatchedPairReport = await send({
      type: 'worker_done',
      subject: 'Done',
      payload: JSON.stringify({
        taskId: first.id,
        dispatchId: followUpDispatch.id,
        outcome: 'succeeded'
      })
    })
    expect(mismatchedPairReport).toMatchObject({
      lifecycle: { action: 'rejected', code: 'task_dispatch_mismatch' }
    })
    expect(mismatchedPairReport).not.toHaveProperty('warnings')
    expect(storedTaskId(mismatchedPairReport)).toBe(first.id)
    expect(db.getTask(followUp.id)?.status).toBe('dispatched')
    expect(db.getDispatchContextById(followUpDispatch.id)?.status).toBe('dispatched')

    // Legitimate matching Task ID and Dispatch ID still settles the active follow-up.
    const matchingReport = await send({
      type: 'worker_done',
      subject: 'Done',
      payload: JSON.stringify({
        taskId: followUp.id,
        dispatchId: followUpDispatch.id,
        outcome: 'succeeded'
      })
    })
    expect(matchingReport).toMatchObject({
      lifecycle: { action: 'completed', taskId: followUp.id, dispatchId: followUpDispatch.id }
    })
    expect(matchingReport).not.toHaveProperty('warnings')
    expect(db.getTask(followUp.id)?.status).toBe('completed')
    expect(db.getDispatchContextById(followUpDispatch.id)?.status).toBe('completed')
  })
})
