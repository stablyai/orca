import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WORKER_DOCK_UNVERIFIED_READY_MS } from '../../../../shared/orchestration/dock/worker-dock'
import { OrchestrationDb } from '../db/orchestration-db'
import { readWorkerDock } from './worker-dock-read'
import {
  paneSignature,
  refreshWorkerDockActivity,
  workerDockActivitySource
} from './worker-dock-activity'
import { subscribeWorkerDock } from './worker-dock-stream'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { mintFleetAgentStatusEvidence } from '../../../../shared/orchestration/fleet/orchestration-fleet-agent-status-evidence'
import type { FleetSessionObservation } from '../../../../shared/orchestration/fleet/orchestration-fleet-projection'
import type * as SessionWorkerLiveness from '../workers/lifecycle/session-worker-liveness'

// The host's verdict on each structured worker's session, as the session-record store would give it.
const sessions = new Map<string, FleetSessionObservation>()
vi.mock('../workers/lifecycle/session-worker-liveness', async (importOriginal) => {
  const actual = await importOriginal<typeof SessionWorkerLiveness>()
  return {
    ...actual,
    createSessionWorkerLivenessReader:
      () =>
      (worker: { agentTerminalHandle: string | null }): FleetSessionObservation | undefined =>
        worker.agentTerminalHandle ? sessions.get(worker.agentTerminalHandle) : undefined
  }
})

const source = '11111111-1111-4111-8111-111111111111'
const party = `orca_session_id:${source}`
let db: OrchestrationDb
beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})
afterEach(() => {
  db.close()
  sessions.clear()
  vi.useRealTimers()
})

function readyStructuredWorker(handle: string, sessionId: string): string {
  const task = db.createTask({ runId: 'run_legacy_local', spec: 'Tidy the release notes' })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { agent: 'claude' }
  })
  db.db
    .prepare('UPDATE dispatch_contexts SET creator_orca_session_id = ? WHERE id = ?')
    .run(source, dispatch.id)
  db.db
    .prepare("UPDATE worker_dispatches SET state = 'ready' WHERE dispatch_id = ?")
    .run(dispatch.id)
  db.db
    .prepare(
      'UPDATE dispatch_contexts SET assignee_handle = ?, assignee_pane_key = ?, process_incarnation = ? WHERE id = ?'
    )
    .run(handle, `pane_${sessionId}`, `structured:${sessionId}`, dispatch.id)
  return dispatch.id
}

// After Orca quits mid-turn, a structured worker's chat has no provider child and no status row.
const runtime: Parameters<typeof refreshWorkerDockActivity>[2] = {
  readAgentStatusOfPanes: () => [],
  readObservedAgentStatusPaneIdentityFn: () => ({ kind: 'unobserved' }),
  getAgentStatusTerminalHandleForPaneKey: () => undefined,
  getTerminalProcessIncarnation: () => null
}

describe('worker dock activity verdict', () => {
  it('shows a worker whose session exited as stopped, not as unavailable, and keeps Stop', () => {
    const exited = readyStructuredWorker('structworker_exited', 'session-exited')
    const unknown = readyStructuredWorker('structworker_unknown', 'session-unknown')
    sessions.set('structworker_exited', { status: 'exited' })
    sessions.set('structworker_unknown', {
      status: 'unverifiable',
      detail: 'The session runs on another host.'
    })

    refreshWorkerDockActivity(db, party, runtime)
    const rows = readWorkerDock(db, { party, direction: 'around', currentOnly: true }).rows

    expect(rows.find((row) => row.dispatchId === exited)).toMatchObject({
      state: 'unexpected',
      // Its dispatch is still open: Stop settles it and there is nothing to clear.
      stoppable: true,
      settlement: null
    })
    // Only a session Orca cannot observe stays unavailable.
    expect(rows.find((row) => row.dispatchId === unknown)?.state).toBe('unavailable')
  })

  it('ages an exited, unsettled worker out of current work like an unverifiable one', () => {
    const now = 1794657600000
    vi.useFakeTimers({ now, toFake: ['Date'] })
    const recent = readyStructuredWorker('structworker_recent', 'session-recent')
    const old = readyStructuredWorker('structworker_old', 'session-old')
    sessions.set('structworker_recent', { status: 'exited' })
    sessions.set('structworker_old', { status: 'exited' })
    const changedAt = db.db.prepare(
      'UPDATE worker_dock_facts SET changed_at = ? WHERE dispatch_id = ?'
    )
    changedAt.run(now - 60_000, recent)
    changedAt.run(now - WORKER_DOCK_UNVERIFIED_READY_MS - 60_000, old)

    refreshWorkerDockActivity(db, party, runtime)
    const current = readWorkerDock(db, { party, direction: 'around', currentOnly: true })

    expect(current.identities.map((row) => row.dispatchId)).toEqual([recent])
  })

  it('uses visibleStateStartedAt when re-subscribing after a follow-up turn began while hidden, with no DB writes', () => {
    const tTurn1 = Date.parse('2026-12-24T11:43:50Z')
    const tTurn2 = Date.parse('2026-12-24T11:48:09Z')
    const tReopen = Date.parse('2026-12-24T11:51:10Z')
    vi.useFakeTimers({ now: tTurn1, toFake: ['Date'] })
    const dispatchId = readyStructuredWorker('structworker_followup', 'session-followup')
    let status: AgentStatusIpcPayload = {
      paneKey: 'pane_session-followup',
      state: 'working',
      prompt: 'First turn',
      connectionId: null,
      structuredHost: 'owned',
      receivedAt: tTurn1,
      stateStartedAt: tTurn1,
      visibleStateStartedAt: tTurn1
    }
    sessions.set('structworker_followup', {
      status: 'live',
      activity: mintFleetAgentStatusEvidence(status, {
        kind: 'unresolved',
        reason: 'pane_not_bound'
      })
    })
    const liveRuntime = {
      readAgentStatusOfPanes: (panes: readonly string[]) =>
        panes.includes(status.paneKey) ? [status] : [],
      readObservedAgentStatusPaneIdentityFn: () => ({ kind: 'unobserved' as const }),
      getAgentStatusTerminalHandleForPaneKey: () => undefined,
      getTerminalProcessIncarnation: () => null,
      subscribeAgentStatusRowChanges: () => () => {}
    }

    // Initial dock subscription observes turn 1 at 11:43:50.
    const seen: ReturnType<typeof readWorkerDock>[] = []
    const stopFirst = subscribeWorkerDock(
      db,
      party,
      (snapshot) => seen.push(snapshot),
      workerDockActivitySource(db, party, liveRuntime),
      true,
      true
    )
    expect(seen.at(-1)?.rows[0]).toMatchObject({
      dispatchId,
      state: 'running',
      changedAt: tTurn1
    })

    // User switches away from coordinator chat, tearing down the dock subscription.
    stopFirst()

    // While hidden, the worker finishes turn 1 and starts turn 2 at 11:48:09.
    status = {
      ...status,
      prompt: 'Follow-up turn',
      receivedAt: tReopen,
      stateStartedAt: tTurn2,
      visibleStateStartedAt: tTurn2
    }

    // User returns to the coordinator chat at 11:51:10; dock age must anchor at 11:48:09, not 11:51:10.
    vi.setSystemTime(tReopen)
    const changesBefore = db.db.prepare('SELECT total_changes() AS n').get()?.n
    const stopSecond = subscribeWorkerDock(
      db,
      party,
      (snapshot) => seen.push(snapshot),
      workerDockActivitySource(db, party, liveRuntime),
      true,
      true
    )
    try {
      expect(seen.at(-1)?.rows[0]).toMatchObject({
        dispatchId,
        state: 'running',
        changedAt: tTurn2
      })
      expect(db.db.prepare('SELECT total_changes() AS n').get()?.n).toBe(changesBefore)
    } finally {
      stopSecond()
    }
  })

  it('clamps future timestamps to now and falls back to local backgroundWait.since when visibleStateStartedAt is absent', () => {
    const t0 = 1_794_657_600_000
    const tLeadStop = t0 + 30_000
    const tNow = t0 + 180_000
    vi.useFakeTimers({ now: tNow, toFake: ['Date'] })
    const futureWorker = readyStructuredWorker('structworker_future', 'session-future')
    const localMon = readyStructuredWorker('structworker_local_mon', 'session-local-mon')
    const remoteMon = readyStructuredWorker('structworker_remote_mon', 'session-remote-mon')
    const statuses: Record<string, AgentStatusIpcPayload> = {
      'pane_session-future': {
        paneKey: 'pane_session-future',
        state: 'working',
        prompt: 'Clock jumped back',
        connectionId: null,
        structuredHost: 'owned',
        receivedAt: tNow,
        stateStartedAt: tNow + 60_000,
        visibleStateStartedAt: tNow + 60_000
      },
      'pane_session-local-mon': {
        paneKey: 'pane_session-local-mon',
        state: 'working',
        workingMode: 'monitoring',
        backgroundCommands: ['pnpm build'],
        mainAgent: { state: 'done', stateStartedAt: tLeadStop, outcome: 'success' },
        prompt: 'Local legacy row',
        connectionId: null,
        structuredHost: 'owned',
        receivedAt: tNow,
        stateStartedAt: t0
      },
      'pane_session-remote-mon': {
        paneKey: 'pane_session-remote-mon',
        state: 'working',
        workingMode: 'monitoring',
        backgroundCommands: ['pnpm build'],
        mainAgent: { state: 'done', stateStartedAt: tNow + 300_000, outcome: 'success' },
        prompt: 'Relayed legacy row',
        connectionId: 'ssh-conn-1',
        structuredHost: 'owned',
        receivedAt: tNow,
        stateStartedAt: t0
      }
    }
    for (const [handle, pane] of [
      ['structworker_future', 'pane_session-future'],
      ['structworker_local_mon', 'pane_session-local-mon'],
      ['structworker_remote_mon', 'pane_session-remote-mon']
    ] as const) {
      sessions.set(handle, {
        status: 'live',
        activity: mintFleetAgentStatusEvidence(statuses[pane], {
          kind: 'unresolved',
          reason: 'pane_not_bound'
        })
      })
    }
    expect(paneSignature([statuses['pane_session-local-mon']], tNow)).toBe(
      paneSignature(
        [{ ...statuses['pane_session-local-mon'], receivedAt: tNow + 5_000, prompt: 'heartbeat' }],
        tNow
      )
    )
    refreshWorkerDockActivity(db, party, {
      ...runtime,
      readAgentStatusOfPanes: (panes) =>
        panes.flatMap((pane) => (statuses[pane] ? [statuses[pane]] : []))
    })
    const rows = readWorkerDock(db, { party, direction: 'around', currentOnly: true }).rows
    expect(rows.find((entry) => entry.dispatchId === futureWorker)).toMatchObject({
      state: 'running',
      changedAt: tNow
    })
    expect(rows.find((entry) => entry.dispatchId === localMon)).toMatchObject({
      state: 'idle',
      changedAt: tLeadStop
    })
    expect(rows.find((entry) => entry.dispatchId === remoteMon)).toMatchObject({
      state: 'idle',
      changedAt: t0
    })
  })

  it('preserves intra-tier row ordering on approval resume via monotonic visibleStateStartedAt', () => {
    const t0 = 1_794_657_600_000
    const tB = t0 + 300_000
    const tAResumed = t0 + 480_000
    const tNow = t0 + 540_000
    vi.useFakeTimers({ now: tNow, toFake: ['Date'] })
    const workerA = readyStructuredWorker('structworker_a', 'session-a')
    const workerB = readyStructuredWorker('structworker_b', 'session-b')
    const statuses: Record<string, AgentStatusIpcPayload> = {
      'pane_session-a': {
        paneKey: 'pane_session-a',
        state: 'working',
        prompt: 'A',
        connectionId: null,
        structuredHost: 'owned',
        receivedAt: tNow,
        stateStartedAt: t0,
        visibleStateStartedAt: tAResumed
      },
      'pane_session-b': {
        paneKey: 'pane_session-b',
        state: 'working',
        prompt: 'B',
        connectionId: null,
        structuredHost: 'owned',
        receivedAt: tNow,
        stateStartedAt: tB,
        visibleStateStartedAt: tB
      }
    }
    sessions.set('structworker_a', {
      status: 'live',
      activity: mintFleetAgentStatusEvidence(statuses['pane_session-a'], {
        kind: 'unresolved',
        reason: 'pane_not_bound'
      })
    })
    sessions.set('structworker_b', {
      status: 'live',
      activity: mintFleetAgentStatusEvidence(statuses['pane_session-b'], {
        kind: 'unresolved',
        reason: 'pane_not_bound'
      })
    })
    refreshWorkerDockActivity(db, party, {
      ...runtime,
      readAgentStatusOfPanes: (panes) =>
        panes.flatMap((pane) => (statuses[pane] ? [statuses[pane]] : []))
    })
    const snapshot = readWorkerDock(db, { party, direction: 'around', currentOnly: true })
    expect(snapshot.identities.map((row) => row.dispatchId)).toEqual([workerA, workerB])
  })
})
