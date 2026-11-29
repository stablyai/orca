import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { scanWorkerTerminalStates } from './worker-terminal-inventory-counts'
import {
  closeOrchestrationReader,
  handleOrchestrationRead
} from '../reader-worker/orchestration-reader-entry'
import type {
  WorkerTerminalListState,
  WorkerTerminalOwnershipState,
  WorkerTerminalReleaseState
} from '../../terminal-authority/release/worker-terminal-ownership'

const ALL_STATES: readonly WorkerTerminalListState[] = [
  'active',
  'reclaimable',
  'retained',
  'release_pending',
  'release_unknown',
  'released'
]

let db: OrchestrationDb
const tempDirs: string[] = []

function makeTempDbPath(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'orca-wt-list-perf-'))
  tempDirs.push(dir)
  return path.join(dir, 'orchestration.db')
}

function addWorker(opts: {
  workerState?: 'starting' | 'ready' | 'succeeded' | 'failed' | 'stopped' | 'abandoned' | null
  handle?: string | null
  followUpOf?: string
  incarnation?: string | null
  resource?: {
    ownership: WorkerTerminalOwnershipState
    release: WorkerTerminalReleaseState
  }
}): string {
  const task = db.createTask({ runId: 'run_legacy_local', spec: 'work' })
  if (opts.workerState === null) {
    const id = `disp_unsupervised_${Math.random().toString(36).slice(2, 10)}`
    db.db
      .prepare(
        `INSERT INTO dispatch_contexts
           (id, task_id, run_id, status, assignee_handle, follow_up_of_dispatch_id, process_incarnation)
         VALUES (?, ?, 'run_legacy_local', 'completed', ?, ?, ?)`
      )
      .run(id, task.id, opts.handle ?? null, opts.followUpOf ?? null, opts.incarnation ?? null)
    return id
  }
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 100,
    taskId: task.id,
    followUpOf: opts.followUpOf,
    startOptions: { agent: 'codex' }
  })
  db.db
    .prepare(
      `UPDATE dispatch_contexts SET status = 'completed', process_incarnation = ? WHERE id = ?`
    )
    .run(opts.incarnation ?? null, dispatch.id)
  db.db
    .prepare(
      `UPDATE worker_dispatches SET state = ?, agent_terminal_handle = ? WHERE dispatch_id = ?`
    )
    .run(opts.workerState ?? 'ready', opts.handle ?? null, dispatch.id)
  if (opts.resource) {
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources
           (id, origin_dispatch_id, owner_dispatch_id, prior_owner_dispatch_ids, terminal_handle,
            process_incarnation, ownership_state, release_state)
         VALUES (?, ?, ?, '[]', ?, ?, ?, ?)`
      )
      .run(
        `res_${dispatch.id}`,
        dispatch.id,
        dispatch.id,
        opts.handle ?? `term_${dispatch.id}`,
        opts.incarnation ?? null,
        opts.resource.ownership,
        opts.resource.release
      )
  }
  return dispatch.id
}

describe('worker-terminal-listing indexed pushdown, SQL counts, and off-main reader contract', () => {
  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
  })
  afterEach(() => {
    closeOrchestrationReader()
    db.close()
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('matches scanWorkerTerminalStates exactly for every state filter and SQL inventory count', () => {
    // Unsupervised with null, empty, and non-empty handle
    addWorker({ workerState: null, handle: null })
    addWorker({ workerState: null, handle: '' })
    addWorker({ workerState: null, handle: 'legacy_term' })
    // Handed-on predecessor with handle (must NOT count as retained)
    const predecessor = addWorker({
      workerState: 'succeeded',
      handle: 'handed_term',
      incarnation: 'proc_handed'
    })
    addWorker({
      workerState: 'ready',
      handle: 'handed_term',
      followUpOf: predecessor,
      incarnation: 'proc_handed',
      resource: { ownership: 'owned', release: 'not_requested' }
    })
    // Resource-backed combinations across ownership, release, and worker states
    addWorker({
      workerState: 'succeeded',
      resource: { ownership: 'owned', release: 'not_requested' }
    })
    addWorker({
      workerState: 'failed',
      resource: { ownership: 'owned', release: 'not_requested' }
    })
    addWorker({
      workerState: 'stopped',
      resource: { ownership: 'owned', release: 'not_requested' }
    })
    addWorker({
      workerState: 'abandoned',
      resource: { ownership: 'owned', release: 'not_requested' }
    })
    addWorker({
      workerState: 'ready',
      resource: { ownership: 'owned', release: 'retained' }
    })
    addWorker({
      workerState: 'ready',
      resource: { ownership: 'external', release: 'not_requested' }
    })
    addWorker({
      workerState: 'ready',
      resource: { ownership: 'user_owned', release: 'not_requested' }
    })
    addWorker({
      workerState: 'succeeded',
      resource: { ownership: 'owned', release: 'requested' }
    })
    addWorker({
      workerState: 'succeeded',
      resource: { ownership: 'owned', release: 'releasing' }
    })
    addWorker({
      workerState: 'succeeded',
      resource: { ownership: 'owned', release: 'unknown' }
    })
    addWorker({
      workerState: 'succeeded',
      resource: { ownership: 'owned', release: 'released' }
    })

    const reference = scanWorkerTerminalStates.call(db, [], [])
    const expectedCounts: Partial<Record<WorkerTerminalListState, number>> = {}
    for (const row of reference) {
      if (row.terminalState) {
        expectedCounts[row.terminalState] = (expectedCounts[row.terminalState] ?? 0) + 1
      }
    }

    const sqlInventory = db.countWorkerTerminalInventory()
    expect(sqlInventory.total).toBe(reference.length)
    expect(sqlInventory.counts).toEqual(expectedCounts)

    for (const state of ALL_STATES) {
      const expectedIds = reference
        .filter((row) => row.terminalState === state)
        .map((row) => row.dispatchId)
      const actualIds = db
        .listWorkerTerminalResources({ terminalState: state })
        .map((row) => row.dispatchId)
      expect(actualIds).toEqual(expectedIds)
      expect(db.countWorkerTerminalInventory({ terminalState: state }).total).toBe(
        expectedIds.length
      )
    }
  })

  it('uses idx_worker_terminal_resources_release for selective terminalState queries and emits cacheable SQL', () => {
    addWorker({
      workerState: 'succeeded',
      handle: 'term_reclaim',
      resource: { ownership: 'owned', release: 'not_requested' }
    })
    const preparedSqls: string[] = []
    const origPrepare = db.db.prepare.bind(db.db)
    const spy = vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
      preparedSqls.push(sql)
      return origPrepare(sql)
    })

    const rows = db.listWorkerTerminalResources({ terminalState: 'reclaimable', limit: 10 })
    const byHandle = db.getWorkerTerminalResourceByHandle('term_reclaim')
    spy.mockRestore()

    expect(rows).toHaveLength(1)
    expect(byHandle?.terminal_handle).toBe('term_reclaim')
    // No SELECT * / SELECT r.* that bypasses SyncDatabase statement caching.
    expect(preparedSqls.some((sql) => /\bSELECT\s+(?:[a-z_]+\.)?\*/i.test(sql))).toBe(false)

    // Verify EXPLAIN QUERY PLAN for the reclaimable pushdown query uses idx_worker_terminal_resources_release.
    const pushdownSql = preparedSqls.find((sql) =>
      sql.includes("r.release_state = 'not_requested'")
    )
    expect(pushdownSql).toBeDefined()
    const planRows = db.db.prepare(`EXPLAIN QUERY PLAN ${pushdownSql!}`).all(10)
    expect(
      planRows.some(
        (row) =>
          typeof row.detail === 'string' &&
          row.detail.includes('idx_worker_terminal_resources_release')
      )
    ).toBe(true)
  })

  it('executes workerTerminalListPage off-main via handleOrchestrationRead and preserves error codes', () => {
    const filePath = makeTempDbPath()
    const fileDb = new OrchestrationDb(filePath)
    try {
      const task = fileDb.createTask({ runId: 'run_legacy_local', spec: 'work' })
      const { dispatch } = fileDb.createStartingWorkerDispatch({
        creator: { kind: 'system' },
        maxDepth: 100,
        taskId: task.id,
        startOptions: { agent: 'codex' }
      })
      fileDb.db
        .prepare(
          `INSERT INTO worker_terminal_resources
             (id, origin_dispatch_id, owner_dispatch_id, prior_owner_dispatch_ids, terminal_handle,
              ownership_state, release_state)
           VALUES ('res_file_1', ?, ?, '[]', 'term_file_1', 'owned', 'not_requested')`
        )
        .run(dispatch.id, dispatch.id)

      const paged = handleOrchestrationRead({
        id: 1,
        path: filePath,
        read: 'workerTerminalListPage',
        args: {
          mode: 'paged',
          limit: 10,
          maxSnapshotRows: 500,
          hasCursor: false,
          needsInventory: true
        }
      })
      expect(paged.ok).toBe(true)
      expect(paged.ok && paged.value).toMatchObject({
        kind: 'ok',
        inventory: { total: 1, counts: { active: 1 } }
      })

      const badCursor = handleOrchestrationRead({
        id: 2,
        path: filePath,
        read: 'workerTerminalListPage',
        args: {
          mode: 'paged',
          limit: 10,
          maxSnapshotRows: 500,
          legacyCursor: 'nonexistent_dispatch',
          hasCursor: true,
          needsInventory: false
        }
      })
      expect(badCursor.ok).toBe(true)
      expect(badCursor.ok && badCursor.value).toMatchObject({
        kind: 'error',
        code: 'invalid_argument'
      })
    } finally {
      closeOrchestrationReader()
      fileDb.close()
    }
  })
})
