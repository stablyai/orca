import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { resolveWorkerLineage } from '../runtime/orchestration/db/dispatch-context/worker-follow-up-lineage'
import { batchResolveWorkerLineages } from '../runtime/orchestration/db/dispatch-context/batch-worker-lineage'
import { readWorkers } from './bot-work-workers-read'
import { BotItemLinkJoin } from './bot-items-link-join'
import type { BotWorkRuntime } from './bot-work-runtime'

let db: OrchestrationDb

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})

afterEach(() => {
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
  it('matches resolveWorkerLineage exactly across follow-up chains and custody transfers', () => {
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
    const result = await readWorkers(runtime, refs)
    spy.mockRestore()

    expect(result.size).toBe(100)
    // N+1 previously ran >1,500 SQL statements for 100 3-hop chains; batched reads use <= 25.
    expect(prepareCalls).toBeLessThanOrEqual(25)
  })

  it('keeps untouched finished workers cached even when unrelated dispatches write mid-read or mid-drain', async () => {
    const settledA = createWorkerChain(1)[0]
    const settledB = createWorkerChain(1)[0]
    const unrelated = createWorkerChain(1)[0]
    const runtime = createRuntime()
    const join = new BotItemLinkJoin(runtime, () => ({ pr: {}, issue: {} }))
    db.workerStatusListener = (dispatchId, change) =>
      join.workersWritten(dispatchId === null ? [] : [dispatchId], change === 'deleted')

    // First read queues settledA & settledB for deferred caching on setImmediate.
    await join.readLinkedWorkers([settledA, settledB])
    // An unrelated dispatch writes before keepLater() drains — must NOT discard settledA & settledB.
    join.workersWritten([unrelated])
    for (let turn = 0; turn < 3; turn += 1) {
      await new Promise((resolve) => setImmediate(resolve))
    }

    const lineageSpy = vi.spyOn(db, 'listWorkerTerminalResources')
    const second = await join.readLinkedWorkers([settledA, settledB])
    expect(second.get(settledA)?.worker?.state).toBe('failed')
    expect(second.get(settledB)?.worker?.state).toBe('failed')
    expect(lineageSpy).not.toHaveBeenCalled()
    lineageSpy.mockRestore()
  })
})
