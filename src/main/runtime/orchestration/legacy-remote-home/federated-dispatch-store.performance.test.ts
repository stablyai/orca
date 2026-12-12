// Incident (#52682, #52809): each waiting coordinator re-lists active federated Dispatches on Electron main
// every 15 s. Local-only profiles must answer from one probe, and profiles with federated history must be
// driven from the live workers' index, not from every federated or Run Dispatch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'

const FEDERATION = {
  environmentId: 'env_peer',
  environmentName: 'peer',
  peerFingerprint: 'fp',
  protocolVersion: 1
}

let db: OrchestrationDb

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})

afterEach(() => {
  vi.restoreAllMocks()
  db.close()
})

function startWorker(runId: string, federated: boolean): string {
  const task = db.createTask({ runId, spec: 'work' })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 50,
    taskId: task.id,
    startOptions: { agent: 'codex' },
    ...(federated ? { federation: FEDERATION } : {})
  })
  return dispatch.id
}

function statementsRun(read: () => unknown): string[] {
  const prepare = db.db.prepare.bind(db.db)
  const seen: string[] = []
  vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
    seen.push(sql)
    return prepare(sql)
  })
  read()
  vi.restoreAllMocks()
  return seen
}

function newRun(): string {
  return db.createRun({ objective: 'o', coordinatorHandle: null, coordinatorPaneKey: null }).id
}

function listed(runId?: string): { ids: string[]; statements: string[]; drivenBy: string } {
  let rows: { dispatch_id: string }[] = []
  const statements = statementsRun(() => (rows = db.listActiveFederatedDispatches(runId)))
  const listing = statements.at(-1) ?? ''
  const args = listing.includes('?') && runId != null ? [runId] : []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: EXPLAIN QUERY PLAN rows always carry a detail column.
  const plan = db.db.prepare(`EXPLAIN QUERY PLAN ${listing}`).all(...args) as { detail: string }[]
  return { ids: rows.map((row) => row.dispatch_id), statements, drivenBy: plan[0]?.detail ?? '' }
}

const BY_LIVE_WORKERS =
  /^(SCAN|SEARCH) wd USING (COVERING )?INDEX idx_worker_dispatches_recoverable\b/
const BY_FEDERATED_ROWS = /^SCAN fd\b/

describe('listActiveFederatedDispatches read bound', () => {
  it('answers a local-only profile without listing, however many workers are live', () => {
    const run = newRun()
    for (let i = 0; i < 40; i += 1) {
      startWorker(run, false)
    }
    const { ids, statements } = listed(run)
    expect(ids).toEqual([])
    expect(statements.filter((sql) => sql.includes('SELECT fd.*'))).toEqual([])
  })

  it('drives a profile with long federated history and few live workers from the live workers', () => {
    const run = newRun()
    for (let i = 0; i < 20; i += 1) {
      db.failDispatch(startWorker(run, true), 'done', { workerProcessExited: true })
    }
    const live = startWorker(run, true)
    const { ids, drivenBy } = listed(run)
    expect(ids).toEqual([live])
    expect(drivenBy).toMatch(BY_LIVE_WORKERS)
  })

  it('drives sparse federated history with many live local workers from the federated rows', () => {
    const run = newRun()
    db.failDispatch(startWorker(run, true), 'done', { workerProcessExited: true })
    for (let i = 0; i < 40; i += 1) {
      startWorker(run, false)
    }
    const { ids, drivenBy } = listed(run)
    expect(ids).toEqual([])
    expect(drivenBy).toMatch(BY_FEDERATED_ROWS)
  })

  it('counts the federated rows left after retention, not their rowid span', () => {
    const run = newRun()
    for (let i = 0; i < 200; i += 1) {
      db.failDispatch(startWorker(run, true), 'done', { workerProcessExited: true })
    }
    db.db.exec(`DELETE FROM federated_dispatches
      WHERE rowid NOT IN ((SELECT min(rowid) FROM federated_dispatches),
                          (SELECT max(rowid) FROM federated_dispatches))`)
    for (let i = 0; i < 40; i += 1) {
      startWorker(run, false)
    }
    const { ids, drivenBy } = listed(run)
    expect(ids).toEqual([])
    expect(drivenBy).toMatch(BY_FEDERATED_ROWS)
  })

  it('returns only the asked Run, and every Run when none is named', () => {
    const mine = newRun()
    const other = newRun()
    const a = startWorker(mine, true)
    const b = startWorker(other, true)
    for (let i = 0; i < 5; i += 1) {
      startWorker(other, false)
    }
    expect(listed(mine).ids).toEqual([a])
    expect(listed().ids).toEqual([a, b])
  })
})
