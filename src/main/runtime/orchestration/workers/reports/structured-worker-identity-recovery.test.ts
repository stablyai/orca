import { afterEach, describe, expect, it } from 'vitest'
import { isOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { agentSessionConversationView } from '../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { OrchestrationSessionCaller } from '../../addressing/orchestration-caller-identity'
import type { RunningStructuredSession } from '../../addressing/session-lineage/structured-session-lineage'
import { OrchestrationDb } from '../../db/orchestration-db'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { structuredWorkerOwned } from '../../terminal-authority/structured-sessions/structured-worker-custody'
import { structuredWorkerProcessIncarnation } from '../../terminal-authority/structured-sessions/structured-worker-incarnation'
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
