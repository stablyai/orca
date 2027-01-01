import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { OrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { OrchestrationDb } from '../db/orchestration-db'
import { readWorkerDock } from './worker-dock-read'
import { projectRemoteSessionWorkers } from '../../rpc/methods/orchestration/worker/session-worker-remote'
import { listRemoteWorkerDispatchesByCreatorSession } from '../db/remote-owned/remote-worker-session-reads'

// The dock and sessionWorkers must show a chat's workers a paired server runs (worker-start --on),
// which this Orca records only in remote_dispatches.
const NOW = 1794657600000
const session = '11111111-1111-4111-8111-111111111111'
const otherSession = '11111111-2222-4222-8222-222222222222'
const party = `orca_session_id:${session}`
const MINUTE = 60_000
let db: OrchestrationDb
let runId: string

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  db = new OrchestrationDb(':memory:')
  const run = db.runs.createRun({
    objective: 'Ship the release',
    coordinatorHandle: 'term_coord',
    coordinatorPaneKey: 'tab-0:33333333-3333-4333-8333-333333333333',
    coordinatorOrcaSessionId: session as OrcaSessionId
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
  creator: string,
  state: { status: string; workerState: string | null; completedAt?: string | null }
): string {
  const task = db.tasks.createTask({
    runId,
    spec: `Settle ${dispatchId}`,
    taskTitle: `Settle ${dispatchId}`
  })
  db.db
    .prepare(
      `INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, task_id, environment_id, status, worker_state, agent, completed_at, creator_orca_session_id)
       VALUES (?, 'peerconv_1', ?, ?, 'env_server', ?, ?, 'claude', ?, ?)`
    )
    .run(
      dispatchId,
      runId,
      task.id,
      state.status,
      state.workerState,
      state.completedAt ?? null,
      creator
    )
  return dispatchId
}

const running = { status: 'dispatched', workerState: 'ready' }

it("shows the chat's remote workers read-only beside its own, and no other chat's", () => {
  const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Tidy the release notes' })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { agent: 'codex' }
  })
  db.db
    .prepare(`UPDATE dispatch_contexts SET creator_orca_session_id = ? WHERE id = ?`)
    .run(session, dispatch.id)
  db.db
    .prepare("UPDATE worker_dispatches SET state = 'ready' WHERE dispatch_id = ?")
    .run(dispatch.id)
  remoteWorker('ctx_remote_mine', session, running)
  remoteWorker('ctx_remote_other', otherSession, running)

  const current = readWorkerDock(db, { party, direction: 'around', currentOnly: true })
  const full = readWorkerDock(db, { party, direction: 'around' })
  for (const snapshot of [current, full]) {
    expect(snapshot.identities.map((row) => row.dispatchId).sort()).toEqual([
      dispatch.id,
      'ctx_remote_mine'
    ])
    const remote = snapshot.rows.find((row) => row.dispatchId === 'ctx_remote_mine')
    expect(remote).toMatchObject({
      state: 'running',
      title: 'Settle ctx_remote_mine',
      agent: 'claude',
      stoppable: false,
      ownerActionsAvailable: false,
      settlement: null
    })
    expect(snapshot.rows.find((row) => row.dispatchId === dispatch.id)).toMatchObject({
      ownerActionsAvailable: true
    })
  }
  expect(current.identities.find((row) => row.dispatchId === 'ctx_remote_mine')).toMatchObject({
    ownerActionsAvailable: false
  })
})

it('lists the same remote workers in the sessionWorkers read, open and settled alike', () => {
  remoteWorker('ctx_remote_mine', session, running)
  remoteWorker('ctx_remote_done', session, {
    status: 'completed',
    workerState: 'succeeded',
    completedAt: new Date(NOW - MINUTE).toISOString()
  })
  remoteWorker('ctx_remote_other', otherSession, running)

  const workers = projectRemoteSessionWorkers(
    listRemoteWorkerDispatchesByCreatorSession(db, session)
  )
  expect(workers.map((worker) => [worker.dispatchId, worker.state, worker.host])).toEqual([
    ['ctx_remote_done', 'completed', 'remote'],
    ['ctx_remote_mine', 'working', 'remote']
  ])
  expect(workers[1]).toMatchObject({
    title: 'Settle ctx_remote_mine',
    agent: 'claude',
    hostEnvironmentId: 'env_server',
    settledAt: null
  })
  expect(workers[0]?.settledAt).toBe(NOW - MINUTE)
})
