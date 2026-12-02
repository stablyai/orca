import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import {
  assertWorkerCapacity,
  readWorkerCapacityUse,
  type WorkerCapacityRequest
} from './worker-capacity-admission'
import { toSqliteUtcTimestamp } from '../utc-timestamp'
import { WORKER_AWAITING_AGENT_STAGE } from './worker-awaiting-agent-stage'

const NOW = Date.parse('2026-12-02T12:00:00Z')
const EPOCH = 'runtime-now'

function request(
  limits: Partial<WorkerCapacityRequest['limits']> = {},
  extra: Partial<WorkerCapacityRequest> = {}
): WorkerCapacityRequest {
  return {
    limits: { maxLive: null, perRepo: {}, ...limits },
    repoId: null,
    runtimeEpoch: EPOCH,
    nowMs: NOW,
    runsAfterRestart: () => false,
    ...extra
  }
}

describe('worker capacity on this host', () => {
  let db: OrchestrationDb
  let runId: string
  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    runId = db.createRun({
      objective: 'capacity',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    }).id
  })
  afterEach(() => db.close())

  /** A worker started here in `epoch`, then moved to `worker` and `dispatch` facts as a test needs. */
  function worker(
    facts: {
      epoch?: string
      state?: string
      stage?: string
      handle?: string | null
      worktreeId?: string | null
      repo?: string
      dispatchStatus?: string
      terminationReason?: string
      updatedMsAgo?: number
      capacity?: WorkerCapacityRequest
    } = {}
  ): string {
    const started = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskSpec: 'work',
      taskRunId: runId,
      runtimeEpoch: facts.epoch ?? EPOCH,
      startOptions: { timeoutMs: 60_000, ...(facts.repo ? { capacityRepoId: facts.repo } : {}) },
      capacity: facts.capacity
    })
    const id = started.dispatch.id
    db.db
      .prepare(
        `UPDATE worker_dispatches
            SET state = ?, stage = ?, agent_terminal_handle = ?, worktree_id = ?, updated_at = ?
          WHERE dispatch_id = ?`
      )
      .run(
        facts.state ?? 'ready',
        facts.stage ?? 'agent_ready',
        facts.handle === undefined ? `term_${id}` : facts.handle,
        facts.worktreeId ?? null,
        toSqliteUtcTimestamp(NOW - (facts.updatedMsAgo ?? 0)),
        id
      )
    db.db
      .prepare(`UPDATE dispatch_contexts SET status = ?, termination_reason = ? WHERE id = ?`)
      .run(facts.dispatchStatus ?? 'dispatched', facts.terminationReason ?? null, id)
    return id
  }

  it('counts only workers still running: not exited, abandoned, stopped, settled or cut by a restart', () => {
    worker() // ready, this runtime
    worker({ state: 'starting', stage: 'accepted', handle: null, updatedMsAgo: 5_000 })
    worker({ state: 'abandoned' })
    worker({ state: 'stopped' })
    worker({ state: 'succeeded', dispatchStatus: 'completed' })
    worker({ dispatchStatus: 'failed' })
    worker({ stage: 'process_exited', terminationReason: 'exited' })
    worker({ terminationReason: 'operator_close' })
    // An orphaned start of this runtime frees its place once its caller stopped waiting.
    worker({ state: 'starting', stage: 'accepted', handle: null, updatedMsAgo: 10 * 60_000 })
    // From before the host restarted: a cut start, and workers the host cannot see running.
    worker({ epoch: 'runtime-before', state: 'starting', stage: 'accepted', handle: null })
    worker({ epoch: 'runtime-before', state: 'start_unknown', handle: null })
    const unverifiable = worker({ epoch: 'runtime-before' })

    expect(readWorkerCapacityUse(db, request()).live).toBe(2)
    // The same row counts while the host sees it running after the restart.
    const seen = request(
      {},
      { runsAfterRestart: (w) => w.dispatchId === unverifiable && w.agentTerminalHandle !== '' }
    )
    expect(readWorkerCapacityUse(db, seen).live).toBe(3)
  })

  it('holds a place for a start waiting on its setup longer than an ordinary start', () => {
    worker({
      state: 'starting',
      stage: WORKER_AWAITING_AGENT_STAGE,
      handle: 'term_setup',
      updatedMsAgo: 30 * 60_000
    })
    expect(readWorkerCapacityUse(db, request()).live).toBe(1)
  })

  it('refuses inside the start transaction, so a second start cannot take the last place', () => {
    const limit = request({ maxLive: 1 })
    worker({ state: 'starting', stage: 'accepted', handle: null, capacity: limit })
    const tasksBefore = db.db.prepare('SELECT count(*) AS n FROM tasks').get()
    let refused: unknown
    try {
      worker({ capacity: limit })
    } catch (error) {
      refused = error
    }
    expect(refused).toMatchObject({
      code: 'capacity_exceeded',
      data: { effectsApplied: false, live: 1, maxLive: 1 }
    })
    // Rolled back with the refusal: no Task, Dispatch or worker row for the refused start.
    expect(db.db.prepare('SELECT count(*) AS n FROM tasks').get()).toEqual(tasksBefore)
    expect(db.db.prepare('SELECT count(*) AS n FROM worker_dispatches').get()).toEqual({ n: 1 })
  })

  it("applies a project's own limit beside the host's", () => {
    worker({ repo: 'repo-a' })
    worker({ worktreeId: 'repo-a::/work/a2' })
    worker({ worktreeId: 'repo-b::/work/b1' })
    const limits = { maxLive: 10, perRepo: { 'repo-a': 2 } }
    expect(() => assertWorkerCapacity(db, request(limits, { repoId: 'repo-b' }))).not.toThrow()
    expect(() => assertWorkerCapacity(db, request(limits, { repoId: 'repo-a' }))).toThrow(
      expect.objectContaining({
        code: 'capacity_exceeded',
        data: expect.objectContaining({ live: 3, repo: { id: 'repo-a', live: 2, max: 2 } })
      })
    )
  })

  it('does not count a legacy federated start, whose worker runs on its server', () => {
    const id = worker()
    db.db
      .prepare(
        `INSERT INTO federated_dispatches (
           dispatch_id, environment_id, environment_name, peer_fingerprint, protocol_version
         ) VALUES (?, 'env', 'server', 'fp', 1)`
      )
      .run(id)
    expect(readWorkerCapacityUse(db, request()).live).toBe(0)
  })
})
