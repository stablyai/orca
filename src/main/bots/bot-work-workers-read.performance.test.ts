// Incident (#52181): Synchronous N+1 SQLite loops in bot-work-workers-read and session-workers-method
// plus a LinkedWorkerStates cache doom loop caused 12x 3.5-6.1s main-thread freezes on macOS.
// This contract enforces O(1) batched lineage/row reads, exact parity with point lookups, and
// race-free per-dispatch write tracking across deferred caching and concurrent follow-ups.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { resolveWorkerLineage } from '../runtime/orchestration/db/dispatch-context/worker-follow-up-lineage'
import { batchResolveWorkerLineages } from '../runtime/orchestration/db/dispatch-context/batch-worker-lineage'
import * as botWorkWorkersRead from './bot-work-workers-read'
import { BotItemLinkJoin } from './bot-items-link-join'
import { LinkedWorkerStates } from './bot-items-linked-worker-states'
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
    const task = db.createTask({ runId: 'run_legacy_local', spec: `Step ${i}` })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 50,
      taskId: task.id,
      followUpOf: prev,
      startOptions: { agent: 'codex' }
    })
    db.failDispatch(dispatch.id, `exit ${i}`, { workerProcessExited: true })
    ids.push(dispatch.id)
    prev = dispatch.id
  }
  return ids
}

function createRuntime(): BotWorkRuntime {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: local failed workers with no terminals read only the DB and an empty status snapshot.
  return {
    getOrchestrationDb: () => db,
    getOrchestrationFleetAgentStatusSnapshot: () => []
  } as unknown as BotWorkRuntime
}

describe('batched bot linked-worker reads & cache isolation contract', () => {
  it('matches hardcoded lineage IDs and resolveWorkerLineage across follow-up chains and custody transfers', () => {
    const chain = createWorkerChain(4)
    const transferredFrom = createWorkerChain(1)[0]
    const transferredTo = createWorkerChain(1)[0]
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources
           (id, origin_dispatch_id, owner_dispatch_id, prior_owner_dispatch_ids, terminal_handle,
            ownership_state, release_state)
         VALUES ('res_xfer', ?, ?, ?, 'term_xfer', 'owned', 'not_requested')`
      )
      .run(transferredFrom, transferredTo, JSON.stringify([transferredFrom]))

    const queryIds = [chain[0], chain[2], chain[3], transferredFrom, transferredTo, 'missing_id']
    const { lineages } = batchResolveWorkerLineages(db, queryIds)

    expect(lineages.get(chain[0])?.latest.id).toBe(chain[3])
    expect(lineages.get(chain[2])?.latest.id).toBe(chain[3])
    expect(lineages.get(chain[3])?.latest.id).toBe(chain[3])
    expect(lineages.get(transferredFrom)?.latest.id).toBe(transferredTo)
    expect(lineages.get(transferredFrom)?.resource?.id).toBe('res_xfer')
    expect(lineages.get(transferredTo)?.latest.id).toBe(transferredTo)
    expect(lineages.get(transferredTo)?.resource?.id).toBe('res_xfer')
    expect(lineages.get('missing_id')).toBeUndefined()

    for (const id of queryIds) {
      const expected = resolveWorkerLineage(db, id)
      const actual = lineages.get(id)
      expect(actual?.latest.id).toBe(expected?.latest.id)
      expect(actual?.resource?.id).toBe(expected?.resource?.id)
    }
  })

  it('reads 100 multi-hop linked workers in O(1) SQL queries instead of N+1 point lookups', async () => {
    const refs: string[] = []
    for (let i = 0; i < 100; i += 1) {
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

    expect(result.size).toBe(100)
    // N+1 previously ran >1,500 SQL statements for 100 3-hop chains; batched reads use <= 25.
    expect(prepareCalls).toBeLessThanOrEqual(25)
  })

  it('keeps untouched finished workers cached across unrelated writes using fake timers', async () => {
    vi.useFakeTimers()
    const settledA = createWorkerChain(1)[0]
    const settledB = createWorkerChain(1)[0]
    const unrelated = createWorkerChain(1)[0]
    const runtime = createRuntime()
    const join = new BotItemLinkJoin(runtime, () => ({ pr: {}, issue: {} }))
    db.workerStatusListener = (dispatchId, change) =>
      join.workersWritten(dispatchId === null ? [] : [dispatchId], change === 'deleted')

    await join.readLinkedWorkers([settledA, settledB])
    join.workersWritten([unrelated])
    await vi.runAllTimersAsync()

    const lineageSpy = vi.spyOn(db, 'listWorkerTerminalResources')
    const second = await join.readLinkedWorkers([settledA, settledB])
    expect(second.get(settledA)?.worker?.state).toBe('failed')
    expect(second.get(settledB)?.worker?.state).toBe('failed')
    expect(lineageSpy).not.toHaveBeenCalled()
  })

  it('blocks stale admission when a write arrives between readStates() return and deferred keep()', async () => {
    vi.useFakeTimers()
    const settled = createWorkerChain(1)[0]
    const taskId = db.getDispatchContextById(settled)!.task_id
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

  it('rereads uncached refs sharing a worker when a cached ref detects a mid-read follow-up', async () => {
    vi.useFakeTimers()
    const [refA, refB] = createWorkerChain(2)
    const runtime = createRuntime()
    const cache = new LinkedWorkerStates(runtime)

    // Cache refA (whose latest dispatch is refB) while leaving refB itself uncached.
    const warmup = await cache.readStates([refA])
    warmup.keep()
    await vi.runAllTimersAsync()

    const origReadWorkers = botWorkWorkersRead.readWorkers
    let createdFollowUpId: string | null = null
    const readSpy = vi
      .spyOn(botWorkWorkersRead, 'readWorkers')
      .mockImplementation(async (rt, ids, lineageOf) => {
        const result = await origReadWorkers(rt, ids, lineageOf)
        if (createdFollowUpId === null) {
          // Simulate follow-up C created while the first readWorkers([refB]) awaited.
          const task = db.createTask({ runId: 'run_legacy_local', spec: 'Follow-up C' })
          const { dispatch } = db.createStartingWorkerDispatch({
            creator: { kind: 'system' },
            maxDepth: 50,
            taskId: task.id,
            followUpOf: refB,
            startOptions: { agent: 'codex' }
          })
          createdFollowUpId = dispatch.id
          cache.noteWrite([refB, dispatch.id])
        }
        return result
      })

    const combined = await cache.readStates([refA, refB])
    readSpy.mockRestore()

    expect(createdFollowUpId).not.toBeNull()
    expect(combined.states.get(refA)?.worker?.dispatchId).toBe(createdFollowUpId)
    expect(combined.states.get(refB)?.worker?.dispatchId).toBe(createdFollowUpId)
  })
})
