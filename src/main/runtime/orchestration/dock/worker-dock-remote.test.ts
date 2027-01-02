import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  isOrcaSessionId,
  type OrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import { OrchestrationDb } from '../db/orchestration-db'
import { readWorkerDock } from './worker-dock-read'
import { listDispatchesCreatedByAny } from '../db/dispatch-context/dispatches-created-by-any-read'
import { recordRemoteStart, reserveRemotePlacement } from '../db/remote-owned/remote-placements'
import { openRemoteRunLink } from '../db/remote-owned/remote-run-links'
import type { OrchestrationWorkerServer } from '../federation/environment-transport'

const NOW = 1794657600000
const sessionText = '11111111-1111-4111-8111-111111111111'
if (!isOrcaSessionId(sessionText)) {
  throw new Error('fixture needs an Orca session id')
}
const session: OrcaSessionId = sessionText
const party = `orca_session_id:${session}`
let db: OrchestrationDb
let runId: string

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  db = new OrchestrationDb(':memory:')
  const run = db.runs.createRun({
    objective: 'Ship the release',
    coordinatorHandle: 'term_coord',
    coordinatorPaneKey: 'tab-0:33333333-3333-4333-8333-333333333333',
    coordinatorOrcaSessionId: session
  })
  runId = run.id
  db.db
    .prepare(
      `INSERT INTO remote_run_links (conversation_id, run_id, environment_id, peer_fingerprint, home_fingerprint, server_name)
       VALUES ('peerconv_1', ?, 'env_server', 'fp_server', 'fp_home', 'MacStudio')`
    )
    .run(runId)
})
afterEach(() => {
  db.close()
  vi.useRealTimers()
})

function remoteWorker(
  dispatchId: string,
  state: {
    status: string
    workerState: string | null
    completedAt?: string | null
    taskStatus?: 'dispatched' | 'failed' | 'completed'
    taskResult?: string | null
    lastFailure?: string | null
    settledHere?: number
    createdAt?: string
  }
): string {
  const task = db.tasks.createTask({
    runId,
    spec: `Settle ${dispatchId}`,
    taskTitle: `Settle ${dispatchId}`
  })
  db.db
    .prepare(`UPDATE tasks SET status = ?, result = ?, completed_at = ? WHERE id = ?`)
    .run(
      state.taskStatus ?? (state.workerState === 'succeeded' ? 'completed' : 'dispatched'),
      state.taskResult ?? null,
      state.completedAt ?? null,
      task.id
    )
  db.db
    .prepare(
      `INSERT OR IGNORE INTO remote_placements (task_id, run_id, environment_id, conversation_id, state, request_key, prior_task_status, dispatch_id, creator_orca_session_id)
       VALUES (?, ?, 'env_server', 'peerconv_1', 'accepted', 'key', 'ready', ?, ?)`
    )
    .run(task.id, runId, dispatchId, session)
  db.db
    .prepare(
      `INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, task_id, environment_id, status, worker_state, agent, completed_at, creator_orca_session_id, last_failure, task_settled_here, created_at)
       VALUES (?, 'peerconv_1', ?, ?, 'env_server', ?, ?, 'claude', ?, ?, ?, ?, ?)`
    )
    .run(
      dispatchId,
      runId,
      task.id,
      state.status,
      state.workerState,
      state.completedAt ?? null,
      session,
      state.lastFailure ?? null,
      state.settledHere ?? 0,
      state.createdAt ?? new Date(NOW).toISOString()
    )
  return dispatchId
}

function sessionWorkers() {
  const { paired } = listDispatchesCreatedByAny(db, { session, connectorOnly: false }, 50)
  return paired?.workers ?? []
}

it('shows a running remote worker in the dock read-only', () => {
  remoteWorker('ctx_remote_mine', { status: 'dispatched', workerState: 'ready' })
  const snapshot = readWorkerDock(db, { party, direction: 'around', currentOnly: true })
  expect(snapshot.identities.map((row) => row.dispatchId)).toEqual(['ctx_remote_mine'])
  expect(snapshot.rows[0]).toMatchObject({
    dispatchId: 'ctx_remote_mine',
    title: 'Settle ctx_remote_mine',
    ownerActionsAvailable: false,
    stoppable: false
  })
})

it('keeps an open remote worker with 50 newer completed ones', () => {
  remoteWorker('ctx_open', {
    status: 'dispatched',
    workerState: 'ready',
    createdAt: new Date(NOW - 10 * 60_000).toISOString()
  })
  for (let i = 0; i < 50; i++) {
    remoteWorker(`ctx_done_${i}`, {
      status: 'completed',
      workerState: 'succeeded',
      completedAt: new Date(NOW - i * 1000).toISOString(),
      createdAt: new Date(NOW - i * 1000).toISOString()
    })
  }
  const workers = sessionWorkers()
  expect(workers.map((row) => row.dispatchId)).toContain('ctx_open')
  expect(workers).toHaveLength(51)
})

it('does not claim an abandoned remote worker exited', () => {
  remoteWorker('ctx_abandoned', {
    status: 'dispatched',
    workerState: 'ready',
    settledHere: 2
  })
  const worker = sessionWorkers().find((row) => row.dispatchId === 'ctx_abandoned')
  expect(worker?.liveness).toBe('unverifiable')
  expect(worker?.state).not.toBe('completed')
})

it('keeps the reason a failed start answer records', () => {
  const server: OrchestrationWorkerServer = {
    environmentId: 'env_server',
    name: 'MacStudio',
    peerFingerprint: 'fp_server',
    homePeerFingerprint: 'fp_home',
    pairingRevision: 1
  }
  const link = openRemoteRunLink(db, runId, server)
  const taskId = 'task_0123456789ab'
  reserveRemotePlacement(db, {
    link,
    taskId,
    requestKey: 'start-key',
    create: { spec: 'work' },
    creator: { kind: 'session', orcaSessionId: session }
  })
  recordRemoteStart(db, {
    conversationId: link.conversation_id,
    taskId,
    dispatchId: 'ctx_start_failed',
    requestKey: 'start-key',
    failure: 'worktree create timed out',
    agent: 'claude'
  })
  const worker = sessionWorkers().find((row) => row.dispatchId === 'ctx_start_failed')
  expect(worker?.state).toBe('failed')
  expect(worker?.summary).toBe('worktree create timed out')
})

it('falls back to last_failure when a failed worker has no report or task result', () => {
  remoteWorker('ctx_failed', {
    status: 'failed',
    workerState: 'failed',
    taskStatus: 'failed',
    lastFailure: 'ENOSPC: server disk full'
  })
  const worker = sessionWorkers().find((row) => row.dispatchId === 'ctx_failed')
  expect(worker?.summary).toBe('ENOSPC: server disk full')
})
