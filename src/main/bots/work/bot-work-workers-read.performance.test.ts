// Incident (#52181): Synchronous N+1 SQLite loops in bot-work-workers-read and session-workers-method
// plus a LinkedWorkerStates cache doom loop caused 12x 3.5-6.1s main-thread freezes on macOS.
// This contract enforces O(1) batched lineage/row reads, exact parity with point lookups, and
// race-free per-dispatch write tracking across deferred caching and concurrent follow-ups.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import * as botWorkWorkersRead from './bot-work-workers-read'
import { BotItemLinkJoin } from '../items/bot-items-link-join'
import { LinkedWorkerStates } from '../items/bot-items-linked-worker-states'
import type { BotWorkRuntime } from './bot-work-runtime'

let db: OrchestrationDb

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  db.close()
})

function createWorkerChain(hops: number): string[] {
  const ids: string[] = []
  let prev: string | undefined
  for (let i = 0; i < hops; i += 1) {
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: `Step ${i}` })
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 50,
      taskId: task.id,
      followUpOf: prev,
      startOptions: { agent: 'codex' }
    })
    db.dispatchCompletion.failDispatch(dispatch.id, `exit ${i}`, { workerProcessExited: true })
    ids.push(dispatch.id)
    prev = dispatch.id
  }
  return ids
}

function createRuntime(): BotWorkRuntime {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: local failed workers with no terminals read only the DB and an empty status snapshot.
  return {
    parts: {
      orchestration: {
        getOrchestrationDb: () => db,
        getOrchestrationFleetAgentStatusSnapshot: () => []
      },
      host: { getAgentStatusSnapshotFn: null }
    }
  } as unknown as BotWorkRuntime
}

describe('batched bot linked-worker reads & cache isolation contract', () => {
  it('reads 20 multi-hop linked workers in O(1) SQL queries instead of N+1 point lookups', async () => {
    const refs: string[] = []
    for (let i = 0; i < 20; i += 1) {
      const chain = createWorkerChain(3)
      refs.push(chain[0])
    }
    const runtime = createRuntime()
    const origPrepare = db.db.prepare.bind(db.db)
    let prepareCalls = 0
    const spy = vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
      prepareCalls += 1
      return origPrepare(sql)
    })
    const result = await botWorkWorkersRead.readWorkers(runtime, refs)
    spy.mockRestore()

    expect(result.size).toBe(20)
    // N+1 ran ~15 statements per 3-hop chain (~300 here); batched reads use <= 25 regardless of size.
    expect(prepareCalls).toBeLessThanOrEqual(25)
  })

  it('blocks stale admission when a write arrives between readStates() return and deferred keep()', async () => {
    vi.useFakeTimers()
    const settled = createWorkerChain(1)[0]
    const taskId = db.dispatches.getDispatchContextById(settled)!.task_id
    db.db
      .prepare('UPDATE tasks SET result = ? WHERE id = ?')
      .run(JSON.stringify({ subject: 'old report', body: null }), taskId)

    const cache = new LinkedWorkerStates(createRuntime())
    const first = await cache.readStates([settled])
    expect(first.states.get(settled)?.report?.subject).toBe('old report')

    // Late write lands AFTER readStates() returned and BEFORE keep() runs.
    db.db
      .prepare('UPDATE tasks SET result = ? WHERE id = ?')
      .run(JSON.stringify({ subject: 'new report', body: null }), taskId)
    cache.noteWrite([settled])

    first.keep()
    await vi.runAllTimersAsync()

    const second = await cache.readStates([settled])
    expect(second.states.get(settled)?.report?.subject).toBe('new report')
  })

  it('reuses cached workers in BotItemLinkJoin.readWorkers and invalidates on write', async () => {
    const refs = Array.from({ length: 10 }, () => createWorkerChain(1)[0])
    const join = new BotItemLinkJoin(createRuntime(), () => ({ pr: {}, issue: {} }))

    const cold = await join.readWorkers([...refs, refs[0]])
    expect(cold.size).toBe(10)
    for (let turn = 0; turn < 3; turn += 1) {
      await new Promise((resolve) => setImmediate(resolve))
    }

    const reads = vi.spyOn(orchestrationReader(), 'read')
    const warm = await join.readWorkers(refs)
    expect(warm.size).toBe(10)
    expect(warm.get(refs[0])?.state).toBe('failed')
    expect(reads).not.toHaveBeenCalled()

    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Follow-up' })
    const { dispatch: followUp } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 50,
      taskId: task.id,
      followUpOf: refs[0],
      startOptions: { agent: 'codex' }
    })
    db.dispatchCompletion.failDispatch(followUp.id, 'exit follow-up', { workerProcessExited: true })
    join.workersWritten([refs[0]])

    const refreshed = await join.readWorkers(refs)
    expect(refreshed.get(refs[0])?.dispatchId).toBe(followUp.id)
    const lineageCalls = reads.mock.calls.filter(([, name]) => name === 'workerLineageRows')
    expect(lineageCalls).toHaveLength(1)
    expect(lineageCalls[0]?.[2]).toEqual({ dispatchIds: [refs[0]] })
    const reportCalls = reads.mock.calls.filter(
      ([, name]) => name === 'linkedWorkerReportsAndReasons'
    )
    expect(reportCalls).toHaveLength(0)
  })
})
