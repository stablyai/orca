import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { WorkerDockSnapshot } from '../../../../shared/orchestration/dock/worker-dock'
import { OrchestrationDb } from '../db/orchestration-db'
import { handOverCoordinatorChatRuns } from '../db/runs/run-coordinator-handover'
import {
  WORKER_DOCK_ELSEWHERE_CANDIDATES_SQL,
  type WorkerDockElsewhereRead
} from './worker-dock-elsewhere'
import { refreshWorkerDockElsewhereActivity } from './worker-dock-elsewhere-activity'
import { readWorkerDock } from './worker-dock-read'
import { subscribeWorkerDock } from './worker-dock-stream'

// OLD was a Home Chat whose worker still runs; NEW replaced it and took its Run over.
const OLD = testOrcaSessionId('6f7a8b9c-adbe-4cf0-8a1b-5d6e7f8a9b0c')
const NEW = testOrcaSessionId('7a8b9cad-becf-4d01-9b2c-6e7f8a9b0c1d')
const OTHER = testOrcaSessionId('8b9cadbe-cfd0-4e12-8c3d-7f8a9b0c1d2e')

let db: OrchestrationDb
beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})
afterEach(() => db.close())

function workerOn(runId: string, creator: OrcaSessionId): string {
  const task = db.createTask({ runId, spec: 'Scan' })
  return db.createStartingWorkerDispatch({
    creator: { kind: 'session', orcaSessionId: creator },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { agent: 'codex' }
  }).dispatch.id
}
function takenOverWorker(): { id: string; runId: string } {
  const run = db.createRun({
    objective: 'Scan',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: OLD
  })
  return { id: workerOn(run.id, OLD), runId: run.id }
}
function settle(id: string, state: string) {
  db.db.prepare('UPDATE worker_dispatches SET state = ? WHERE dispatch_id = ?').run(state, id)
}
const read = (session: OrcaSessionId) =>
  readWorkerDock(db, {
    party: formatOrcaSessionAddress(session),
    direction: 'around',
    currentOnly: true
  })
const own = (session: OrcaSessionId) => read(session).identities.map((row) => row.dispatchId)
const elsewhere = (snapshot: WorkerDockSnapshot | undefined) =>
  (snapshot?.elsewhere ?? []).map((row) => [row.source, row.running])
const open = (session: OrcaSessionId, seen: WorkerDockSnapshot[]) =>
  subscribeWorkerDock(
    db,
    formatOrcaSessionAddress(session),
    (value) => seen.push(value),
    undefined,
    true,
    true
  )
const microtasks = async () => {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
  }
}

describe('workers on Runs a chat took over', () => {
  it('counts each active worker once in the chat that took the Run over, until it finishes', () => {
    const { id } = takenOverWorker()
    expect(elsewhere(read(NEW))).toEqual([])
    expect(handOverCoordinatorChatRuns(db, OLD, NEW)).toBe(true)
    expect(elsewhere(read(NEW))).toEqual([[OLD, 1]])
    expect(own(NEW)).toEqual([])
    expect(db.workerDockSources.read(NEW)?.open).toBe(true)
    // The chat that started it keeps it as its own row, where Stop and Clear stay.
    expect(own(OLD)).toEqual([id])
    expect(read(OLD).elsewhere).toBeUndefined()
    settle(id, 'succeeded')
    expect(elsewhere(read(NEW))).toEqual([])
    expect(db.workerDockSources.read(NEW)?.open).toBe(false)
  })

  it('stops counting once an older writer rebinds the Run without clearing the session id', () => {
    const { runId } = takenOverWorker()
    handOverCoordinatorChatRuns(db, OLD, NEW)
    expect(elsewhere(read(NEW))).toEqual([[OLD, 1]])
    db.db
      .prepare(
        "UPDATE runs SET coordinator_pane_key = 'tab:pane', consumer_generation = consumer_generation + 1 WHERE id = ?"
      )
      .run(runId)
    expect(elsewhere(read(NEW))).toEqual([])
  })

  it('reads them from the chat’s Runs and only those Runs’ active Dispatches', () => {
    const plan = db.db
      .prepare(`EXPLAIN QUERY PLAN ${WORKER_DOCK_ELSEWHERE_CANDIDATES_SQL}`)
      .all(NEW)
      .map((row) => String(row.detail))
    expect(plan.slice(plan.indexOf('UNION ALL') + 1)).toEqual([
      'SEARCH r USING INDEX idx_runs_coordinator_orca_session_id (coordinator_orca_session_id=?)',
      'SEARCH c USING INDEX idx_dispatch_run_status (run_id=? AND status=?)',
      'SEARCH f USING INDEX sqlite_autoindex_worker_dock_facts_1 (dispatch_id=?)',
      'SEARCH w USING INDEX sqlite_autoindex_worker_dispatches_1 (dispatch_id=?)'
    ])
  })

  it('never counts its own workers or their helpers there, and reads a worker reached twice once', () => {
    const { id, runId } = takenOverWorker()
    handOverCoordinatorChatRuns(db, OLD, NEW)
    const mine = workerOn(runId, NEW)
    const helper = workerOn(runId, OTHER)
    db.db
      .prepare('UPDATE dispatch_contexts SET creator_dispatch_id = ? WHERE id = ?')
      .run(mine, helper)
    expect(own(NEW)).toEqual([mine])
    expect(elsewhere(read(NEW))).toEqual([[OLD, 1]])
    // NEW also handed OLD work by mail, so both arms reach OLD's ready worker.
    db.insertMessage({
      from: formatOrcaSessionAddress(NEW),
      to: formatOrcaSessionAddress(OLD),
      subject: 'Run the scan',
      type: 'handoff'
    })
    settle(id, 'ready')
    const runtime: Parameters<typeof refreshWorkerDockElsewhereActivity>[3] = {
      readAgentStatusOfPanes: () => [],
      readObservedAgentStatusPaneIdentityFn: () => ({ kind: 'unobserved' }),
      getAgentStatusTerminalHandleForPaneKey: () => undefined,
      getTerminalProcessIncarnation: () => null
    }
    let counted: WorkerDockElsewhereRead | undefined
    const idleRead = () =>
      readWorkerDock(
        db,
        { party: formatOrcaSessionAddress(NEW), direction: 'around', currentOnly: true },
        {
          refreshElsewhere: (ready) => {
            refreshWorkerDockElsewhereActivity(db, NEW, ready, runtime)
          },
          onElsewhere: (value) => {
            counted = value
          }
        }
      )
    const first = idleRead()
    expect(elsewhere(first)).toEqual([[OLD, 1]])
    expect(counted?.ready.get(OLD)).toEqual([id])
    expect(counted?.counted).toEqual([{ source: OLD, dispatchId: id }])
    // Nothing changed, so idle reads keep the revision and an open island publishes nothing.
    const settled = idleRead().revision
    expect(idleRead().revision).toBe(settled)
    expect(idleRead().revision).toBe(settled)
  })

  it('shows in an open island once the Run is handed over, and leaves it when the worker ends', async () => {
    const { id } = takenOverWorker()
    const seen: WorkerDockSnapshot[] = []
    const stop = open(NEW, seen)
    try {
      expect(elsewhere(seen.at(-1))).toEqual([])
      handOverCoordinatorChatRuns(db, OLD, NEW)
      await microtasks()
      expect(elsewhere(seen.at(-1))).toEqual([[OLD, 1]])
      db.markWorkerDispatchReady(id)
      db.beginWorkerStop(id, 'epoch')
      await microtasks()
      expect(elsewhere(seen.at(-1))).toEqual([[OLD, 1]])
      const pushed = seen.length
      db.settleWorkerStop(id)
      await microtasks()
      expect(seen.length).toBe(pushed + 1)
      expect(elsewhere(seen.at(-1))).toEqual([])
      expect(db.workerDockSources.read(NEW)?.open).toBe(false)
    } finally {
      stop()
    }
  })

  it('leaves the open island of the chat that hands the Run on', async () => {
    // NEW took OLD's Run over and shows OLD's worker; NEW hands the Run on to OTHER.
    takenOverWorker()
    handOverCoordinatorChatRuns(db, OLD, NEW)
    const seen: WorkerDockSnapshot[] = []
    const stop = open(NEW, seen)
    try {
      expect(elsewhere(seen.at(-1))).toEqual([[OLD, 1]])
      handOverCoordinatorChatRuns(db, NEW, OTHER)
      await microtasks()
      expect(elsewhere(seen.at(-1))).toEqual([])
      expect(elsewhere(read(OTHER))).toEqual([[OLD, 1]])
    } finally {
      stop()
    }
  })

  it('moves to the chat a Run is bound to in open islands of both chats', async () => {
    const { runId } = takenOverWorker()
    handOverCoordinatorChatRuns(db, OLD, NEW)
    const fromNew: WorkerDockSnapshot[] = []
    const fromOther: WorkerDockSnapshot[] = []
    const stopNew = open(NEW, fromNew)
    const stopOther = open(OTHER, fromOther)
    try {
      expect(elsewhere(fromNew.at(-1))).toEqual([[OLD, 1]])
      db.bindRun({
        runId,
        coordinatorHandle: null,
        coordinatorPaneKey: null,
        coordinatorOrcaSessionId: OTHER
      })
      await microtasks()
      expect(elsewhere(fromOther.at(-1))).toEqual([[OLD, 1]])
      expect(db.workerDockSources.read(OTHER)?.open).toBe(true)
      expect(elsewhere(fromNew.at(-1))).toEqual([])
      expect(db.workerDockSources.read(NEW)?.open).toBe(false)
    } finally {
      stopNew()
      stopOther()
    }
  })

  it('leaves the open island when a run-use of its own Run unbinds the taken-over one', async () => {
    takenOverWorker()
    handOverCoordinatorChatRuns(db, OLD, NEW)
    const ownRun = db.createRun({
      objective: 'Fix',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: NEW
    })
    const seen: WorkerDockSnapshot[] = []
    const stop = open(NEW, seen)
    try {
      expect(elsewhere(seen.at(-1))).toEqual([[OLD, 1]])
      db.bindRun({
        runId: ownRun.id,
        coordinatorHandle: null,
        coordinatorPaneKey: null,
        coordinatorOrcaSessionId: NEW
      })
      await microtasks()
      expect(elsewhere(seen.at(-1))).toEqual([])
      expect(db.workerDockSources.read(NEW)?.open).toBe(false)
    } finally {
      stop()
    }
  })
})
