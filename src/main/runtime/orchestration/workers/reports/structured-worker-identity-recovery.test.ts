import { afterEach, describe, expect, it, vi } from 'vitest'
import { isOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { agentSessionConversationView } from '../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { OrchestrationSessionCaller } from '../../addressing/orchestration-caller-identity'
import type { RunningStructuredSession } from '../../addressing/session-lineage/structured-session-lineage'
import { crewRecipientOwnerQueries } from '../../crew/crew-recipient-owner-queries'
import { batchReadDispatchWorkerRows } from '../../db/dispatch-context/batch-worker-lineage'
import { OrchestrationDb } from '../../db/orchestration-db'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { structuredWorkerOwned } from '../../terminal-authority/structured-sessions/structured-worker-custody'
import { structuredWorkerProcessIncarnation } from '../../terminal-authority/structured-sessions/structured-worker-incarnation'
import { createOrchestrationRpcHarness } from '../../../rpc/methods/orchestration/rpc-test-harness'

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

/** The Dispatch owning the row each reader picks for the handle or its process. */
function currentRowOwners(db: OrchestrationDb, dispatchId: string) {
  const crew = crewRecipientOwnerQueries(db)
  const [identity] = crew.identity([{ root: SESSION_ID, incarnation: INCARNATION, handle: HANDLE }])
  const [byHandle] = crew.dispatches([
    { key: 'worker', handle: HANDLE, caller: false, pane: null, suffix: null }
  ])
  const [followUp] = crew.followUps([dispatchId])
  return {
    handle: db.getWorkerTerminalResourceByHandle(HANDLE)?.owner_dispatch_id,
    process: db.getWorkerTerminalResourceByProcessIncarnation(INCARNATION)?.owner_dispatch_id,
    sessionParty: db.readSessionPartyRows([SESSION_ID])[0]?.resource?.owner_dispatch_id,
    fleet: batchReadDispatchWorkerRows(db, [], {
      structuredHandlesToFetch: [HANDLE]
    }).resourcesByHandle.get(HANDLE)?.owner_dispatch_id,
    crewIdentity: identity?.identity_resource?.owner_dispatch_id,
    crewCustody: identity?.custody_resource?.owner_dispatch_id,
    crewDispatch: byHandle?.nested_resource?.owner_dispatch_id,
    crewFollowUp: followUp?.nested_resource?.owner_dispatch_id
  }
}

function everyReader(owner: string) {
  return {
    handle: owner,
    process: owner,
    sessionParty: owner,
    fleet: owner,
    crewIdentity: owner,
    crewCustody: owner,
    crewDispatch: owner,
    crewFollowUp: owner
  }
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

  it('reads the unreleased, then newest, row for a reused handle in every lookup', () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    const dispatchId = seedActiveDispatch(db)
    const sameSecond = '2026-12-19 07:00:00'
    const released = { ownershipState: 'released', releaseState: 'released' } as const

    seedResource(db, { id: 'wtr_1', dispatchId: 'ctx_1', ...released, updatedAt: sameSecond })
    seedResource(db, { id: 'wtr_2', dispatchId: 'ctx_2', ...released, updatedAt: sameSecond })
    expect(currentRowOwners(db, dispatchId)).toEqual(everyReader('ctx_2'))

    seedResource(db, {
      id: 'wtr_3',
      dispatchId,
      ownershipState: 'owned',
      releaseState: 'not_requested',
      updatedAt: sameSecond
    })
    expect(currentRowOwners(db, dispatchId)).toEqual(everyReader(dispatchId))

    // Restart recovery bumps the released row's updated_at past the active row's.
    db.recordWorkerTerminalRecoveryAttempt('wtr_1', 'ctx_1')
    expect(currentRowOwners(db, dispatchId)).toEqual(everyReader(dispatchId))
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

describe('structured worker follow-up report', () => {
  const harness = createOrchestrationRpcHarness()

  afterEach(() => {
    harness.cleanup()
    vi.restoreAllMocks()
  })

  function setupFollowUp() {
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
    const send = (
      params: { type: string; subject: string; payload: string },
      sessionId = SESSION_ID
    ) => {
      if (!isOrcaSessionId(sessionId)) {
        throw new Error('fixture session id must be a valid Orca session id')
      }
      const orchestrationCaller: OrchestrationSessionCaller = {
        address: HANDLE,
        terminalHandle: HANDLE,
        paneKey: PANE_KEY,
        orcaSessionId: sessionId,
        sessionId,
        workspaceId: 'repo::/repo'
      }
      return harness.call(
        'orchestration.send',
        { from: HANDLE, ...params },
        { ...ctx, orchestrationCaller }
      )
    }
    return { db, first, followUp, followUpDispatch, send }
  }

  it('settles the follow-up it names when the verified session quotes its earlier Task', async () => {
    const { db, first, followUp, followUpDispatch, send } = setupFollowUp()

    const report = await send({
      type: 'worker_done',
      subject: 'Done',
      payload: JSON.stringify({
        taskId: first.id,
        dispatchId: followUpDispatch.id,
        outcome: 'succeeded'
      })
    })

    expect(report).toMatchObject({
      lifecycle: { action: 'completed', taskId: followUp.id, dispatchId: followUpDispatch.id },
      warnings: [{ code: 'stale_task_id' }]
    })
    expect(db.getDispatchContextById(followUpDispatch.id)?.status).toBe('completed')
  })

  it('refuses a verified session whose report names a Task outside its follow-up chain', async () => {
    const { db, followUpDispatch, send } = setupFollowUp()
    const unrelated = db.createTask({ spec: 'unrelated assignment' })

    const report = await send({
      type: 'worker_done',
      subject: 'Done',
      payload: JSON.stringify({
        taskId: unrelated.id,
        dispatchId: followUpDispatch.id,
        outcome: 'succeeded'
      })
    })

    expect(report).toMatchObject({
      lifecycle: { action: 'rejected', code: 'task_dispatch_mismatch' }
    })
    expect(db.getDispatchContextById(followUpDispatch.id)?.status).toBe('dispatched')
  })

  it('refuses a report from a session that is not the process its Dispatch started', async () => {
    const { db, followUp, followUpDispatch, send } = setupFollowUp()

    const report = await send(
      {
        type: 'worker_done',
        subject: 'Done',
        payload: JSON.stringify({
          taskId: followUp.id,
          dispatchId: followUpDispatch.id,
          outcome: 'succeeded'
        })
      },
      OTHER_SESSION_ID
    )

    expect(report).toMatchObject({ lifecycle: { action: 'rejected' } })
    expect(db.getDispatchContextById(followUpDispatch.id)?.status).toBe('dispatched')
  })
})
