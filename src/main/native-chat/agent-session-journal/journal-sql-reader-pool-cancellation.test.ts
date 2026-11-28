import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { JournalSqlReaderPool } from './journal-sql-reader-pool'
import * as readerSpawn from './journal-sql-reader-spawn'
import { createJournalSqlReaderDispatch } from './journal-sql-reader-dispatch'
import type {
  JournalSqlReaderCancellation,
  JournalSqlReaderOperation,
  JournalSqlReaderReply,
  JournalSqlReaderRequest
} from './journal-sql-reader-protocol'
import type { HostedWorkerThread } from '../../utility-worker-host/utility-worker-host-protocol'

type ControlledWorker = {
  index: number
  worker: HostedWorkerThread
  cancelled: number[]
  terminated: boolean
}

function createControlledSpawner(
  handle: (
    workerIndex: number,
    id: number,
    operation: JournalSqlReaderOperation,
    signal: AbortSignal | undefined,
    reply: (message: JournalSqlReaderReply) => void
  ) => Promise<void>
): {
  workers: ControlledWorker[]
  spawner: readerSpawn.JournalSqlReaderSpawner
} {
  const workers: ControlledWorker[] = []
  const spawner: readerSpawn.JournalSqlReaderSpawner = () => {
    const index = workers.length
    const emitter = new EventEmitter()
    const record: ControlledWorker = {
      index,
      worker: null as unknown as HostedWorkerThread,
      cancelled: [],
      terminated: false
    }
    const dispatch = createJournalSqlReaderDispatch((id, operation, signal) =>
      handle(index, id, operation, signal, (message) => {
        emitter.emit('message', message)
      })
    )
    const worker: HostedWorkerThread = {
      postMessage(message: unknown) {
        const msg = message as JournalSqlReaderRequest | JournalSqlReaderCancellation
        if ('cancel' in msg) {
          record.cancelled.push(msg.cancel)
        }
        queueMicrotask(() => dispatch(msg))
      },
      ref() {},
      unref() {},
      async terminate() {
        record.terminated = true
        emitter.emit('exit', 0)
        return 0
      },
      on(event: string, listener: (...args: any[]) => void) {
        return emitter.on(event, listener)
      },
      once(event: string, listener: (...args: any[]) => void) {
        return emitter.once(event, listener)
      },
      off(event: string, listener: (...args: any[]) => void) {
        return emitter.off(event, listener)
      },
      removeAllListeners(event?: string) {
        return emitter.removeAllListeners(event)
      }
    }
    record.worker = worker
    workers.push(record)
    queueMicrotask(() => emitter.emit('message', { type: 'ready' } satisfies JournalSqlReaderReply))
    return worker
  }
  return { workers, spawner }
}

const spillRequest = (itemId: string) =>
  ({
    sessionId: 'session-1',
    epoch: 'epoch-1',
    operation: {
      kind: 'continuation-spill' as const,
      spill: { itemId, field: 'output' as const, revision: 2, path: `/tmp/${itemId}.spill` }
    }
  }) as const

const latestStopRequest = {
  sessionId: 'session-1',
  epoch: 'epoch-1',
  operation: { kind: 'latest-stop' as const }
} as const

const usageLimitCutRequest = {
  sessionId: 'session-1',
  epoch: 'epoch-1',
  operation: { kind: 'usage-limit-cut' as const }
} as const

describe('JournalSqlReaderPool cancellation isolation', () => {
  const pools: JournalSqlReaderPool[] = []

  afterEach(async () => {
    vi.restoreAllMocks()
    while (pools.length > 0) {
      await pools.pop()!.close()
    }
  })

  it('never queues Stop point:work behind a cancelled held continuation-spill when all 4 slots are busy', async () => {
    const spillEntered = Promise.withResolvers<void>()
    const releaseSpill = Promise.withResolvers<void>()
    const fastEntered: PromiseWithResolvers<void>[] = [
      Promise.withResolvers<void>(),
      Promise.withResolvers<void>(),
      Promise.withResolvers<void>()
    ]
    const releaseFast = Promise.withResolvers<void>()
    let fastCount = 0
    let workAssignedToWorker: number | null = null
    let spillWroteAfterAbort = false

    const { workers, spawner } = createControlledSpawner(
      async (workerIndex, id, operation, signal, reply) => {
        if (
          operation.kind === 'point' &&
          operation.request.operation.kind === 'continuation-spill'
        ) {
          spillEntered.resolve()
          await releaseSpill.promise
          if (signal?.aborted) {
            reply({
              type: 'failed',
              id,
              error: { name: 'Error', message: 'journal continuation export cancelled' }
            })
            return
          }
          spillWroteAfterAbort = true
          reply({ type: 'point', id, result: { kind: 'continuation-spill', bytes: 1024 } })
          return
        }
        if (operation.kind === 'point' && operation.request.operation.kind === 'latest-stop') {
          const slotIndex = fastCount++
          fastEntered[slotIndex]?.resolve()
          await releaseFast.promise
          reply({ type: 'point', id, result: { kind: 'latest-stop', stop: null } })
          return
        }
        if (operation.kind === 'point' && operation.request.operation.kind === 'usage-limit-cut') {
          workAssignedToWorker = workerIndex
          reply({
            type: 'point',
            id,
            result: { kind: 'usage-limit-cut', cut: null }
          })
        }
      }
    )
    vi.spyOn(readerSpawn, 'spawnJournalSqlReader').mockImplementation(spawner)

    const pool = new JournalSqlReaderPool('/tmp/test.db', '/tmp/orig.db', '/tmp/reader.js')
    pools.push(pool)

    const spillController = new AbortController()
    const spillPromise = pool.point(spillRequest('item-1'), spillController.signal)
    await spillEntered.promise

    // Fill slots 1, 2, 3 with concurrent fast reads so every slot has pendingCount === 1.
    const fastReads = [
      pool.point(latestStopRequest),
      pool.point(latestStopRequest),
      pool.point(latestStopRequest)
    ]
    await Promise.all(fastEntered.map((gate) => gate.promise))
    expect(workers).toHaveLength(4)

    // Stop aborts the continuation-spill while the spill remains held on worker 0.
    spillController.abort(new Error('stopped while starting'))
    expect(workers[0]!.cancelled).toHaveLength(1)

    // Immediately issue Stop's point read while all 4 slots have pendingCount === 1.
    const workPromise = pool.point(usageLimitCutRequest)
    releaseFast.resolve()
    await Promise.all(fastReads)

    const race = await Promise.race([
      workPromise.then(() => 'work-completed' as const),
      new Promise<'timed-out'>((resolve) => setTimeout(() => resolve('timed-out'), 250))
    ])

    expect(race).toBe('work-completed')
    expect(workAssignedToWorker).not.toBe(0)
    expect(workAssignedToWorker).not.toBeNull()

    releaseSpill.resolve()
    await expect(spillPromise).rejects.toThrow(/cancelled/)
    expect(spillWroteAfterAbort).toBe(false)
  })

  it('bounds concurrent continuation exports so regular reads remain unblocked and waiting exports abort cleanly', async () => {
    const spill1Entered = Promise.withResolvers<void>()
    const spill2Entered = Promise.withResolvers<void>()
    const releaseSpills = Promise.withResolvers<void>()
    let spillsStarted = 0

    const { workers, spawner } = createControlledSpawner(
      async (_workerIndex, id, operation, signal, reply) => {
        if (
          operation.kind === 'point' &&
          operation.request.operation.kind === 'continuation-spill'
        ) {
          spillsStarted += 1
          if (spillsStarted === 1) {
            spill1Entered.resolve()
          }
          if (spillsStarted === 2) {
            spill2Entered.resolve()
          }
          await releaseSpills.promise
          if (signal?.aborted) {
            reply({
              type: 'failed',
              id,
              error: { name: 'Error', message: 'journal continuation export cancelled' }
            })
            return
          }
          reply({ type: 'point', id, result: { kind: 'continuation-spill', bytes: 1024 } })
          return
        }
        if (operation.kind === 'point' && operation.request.operation.kind === 'latest-stop') {
          reply({ type: 'point', id, result: { kind: 'latest-stop', stop: null } })
        }
      }
    )
    vi.spyOn(readerSpawn, 'spawnJournalSqlReader').mockImplementation(spawner)

    const pool = new JournalSqlReaderPool('/tmp/test.db', '/tmp/orig.db', '/tmp/reader.js')
    pools.push(pool)

    const c1 = new AbortController()
    const c2 = new AbortController()
    const c3 = new AbortController()

    const s1 = pool.point(spillRequest('item-1'), c1.signal)
    const s2 = pool.point(spillRequest('item-2'), c2.signal)
    await Promise.all([spill1Entered.promise, spill2Entered.promise])

    // 3rd spill must wait at the bounded continuation gate rather than consuming the remaining slots.
    const s3 = pool.point(spillRequest('item-3'), c3.signal)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(spillsStarted).toBe(2)

    // Aborting the waiting 3rd spill settles it immediately without touching a worker.
    c3.abort(new Error('stopped before dispatch'))
    await expect(s3).rejects.toThrow(/stopped before dispatch/)
    expect(spillsStarted).toBe(2)

    // Regular reads still complete immediately while both spills are held.
    const stopRead = await Promise.race([
      pool.point(latestStopRequest).then(() => 'completed' as const),
      new Promise<'timed-out'>((resolve) => setTimeout(() => resolve('timed-out'), 250))
    ])
    expect(stopRead).toBe('completed')

    // A 4th spill queued behind the two held spills rejects cleanly when the pool closes.
    const s4 = pool.point(spillRequest('item-4'))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(spillsStarted).toBe(2)

    // Closing the pool terminates workers and rejects both held and queued spills cleanly.
    const closed = pool.close()
    releaseSpills.resolve()
    await expect(s4).rejects.toThrow(/closed/)
    await expect(s1).rejects.toThrow()
    await expect(s2).rejects.toThrow()
    await closed
    expect(workers.every((w) => w.terminated)).toBe(true)
  })
})
