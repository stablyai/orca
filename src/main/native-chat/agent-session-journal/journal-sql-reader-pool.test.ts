import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HostedWorkerThread } from '../../utility-worker-host/utility-worker-host-protocol'
import { JournalSqlReaderPool } from './journal-sql-reader-pool'
import type { JournalSqlReaderReply, JournalSqlReaderRequest } from './journal-sql-reader-protocol'
import * as readerSpawn from './journal-sql-reader-spawn'

function isReaderRequest(message: unknown): message is JournalSqlReaderRequest {
  return (
    typeof message === 'object' && message !== null && 'id' in message && 'operation' in message
  )
}

function captureRejection(promise: Promise<unknown>): Promise<string> {
  return promise.then(
    () => 'resolved',
    (error: unknown) => (error instanceof Error ? error.message : String(error))
  )
}

class FakePoolWorker extends EventEmitter implements HostedWorkerThread {
  readonly posted: JournalSqlReaderRequest[] = []
  terminated = false
  exited = false
  private readonly exitResolvers = Promise.withResolvers<number>()
  private readonly hangOnTerminate: boolean
  private readonly rejectOnTerminate: Error | undefined

  constructor(options: { hangOnTerminate?: boolean; rejectOnTerminate?: Error } = {}) {
    super()
    this.hangOnTerminate = options.hangOnTerminate ?? false
    this.rejectOnTerminate = options.rejectOnTerminate
  }

  postMessage(message: unknown): void {
    if (!isReaderRequest(message)) {
      throw new Error('unexpected non-request message posted to FakePoolWorker')
    }
    this.posted.push(message)
    this.emit('test:post', message)
  }

  reply(message: JournalSqlReaderReply): void {
    this.emit('message', message)
  }

  ref(): void {}
  unref(): void {}

  terminate(): Promise<number> {
    this.terminated = true
    if (this.rejectOnTerminate) {
      return Promise.reject(this.rejectOnTerminate)
    }
    if (this.hangOnTerminate) {
      return this.exitResolvers.promise
    }
    queueMicrotask(() => this.finishExit(0))
    return this.exitResolvers.promise
  }

  finishExit(code = 0): void {
    if (this.exited) {
      return
    }
    this.exited = true
    this.emit('exit', code)
    this.exitResolvers.resolve(code)
  }
}

const metadataReply = (id: number): JournalSqlReaderReply => ({
  type: 'point',
  id,
  result: {
    kind: 'metadata',
    cursor: { epoch: 'epoch-1', sequence: id },
    physicalCursor: { epoch: 'epoch-1', sequence: id },
    oldestSequence: 0,
    highestFence: 1,
    queueRevision: 'rev-1',
    queueWaitingCount: 0,
    lastActivityAt: id * 1000,
    historyOrigin: null
  }
})

const forkInput = {
  source: {
    sessionId: 'chat-1',
    throughItemId: 'item-1',
    capability: 'checkpoint' as const,
    retained: 'retained-1',
    location: {
      executionHostId: 'local' as const,
      wslDistro: null,
      workspaceId: 'ws-1',
      workspaceKind: 'folder' as const
    },
    submissionsToken: null
  }
}

const cleanup: (() => Promise<void> | void)[] = []

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const step of cleanup.splice(0).toReversed()) {
    await step()
  }
})

describe('JournalSqlReaderPool retiring reader bounds', () => {
  it('bounds live and retiring workers when termination hangs, then recovers once a retiring slot exits', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const workers: FakePoolWorker[] = []
    let nextWorkerHealthy = false
    vi.spyOn(readerSpawn, 'spawnJournalSqlReader').mockImplementation(() => {
      const worker = new FakePoolWorker({ hangOnTerminate: !nextWorkerHealthy })
      if (nextWorkerHealthy) {
        worker.on('test:post', (message: JournalSqlReaderRequest) => {
          worker.reply(metadataReply(message.id))
        })
        queueMicrotask(() => worker.reply({ type: 'ready' }))
      }
      workers.push(worker)
      return worker
    })

    const pool = new JournalSqlReaderPool('chat.db', 'orig.db', 'worker.js')
    cleanup.push(async () => {
      for (const worker of workers) {
        worker.finishExit(0)
      }
      await pool.close()
    })

    for (let attempt = 0; attempt < 20; attempt += 1) {
      const outcome = captureRejection(
        pool.point({
          sessionId: `chat-${attempt}`,
          operation: { kind: 'metadata' }
        })
      )
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await outcome).toBe(
        attempt < 8
          ? 'journal SQL reader did not open within 10000 ms'
          : 'journal SQL reader pool is at capacity (0 active, 8 retiring)'
      )
    }

    expect(workers).toHaveLength(8)
    expect(workers.every((worker) => worker.terminated && !worker.exited)).toBe(true)

    // Once one stalled retiring worker exits, capacity opens for a healthy replacement.
    nextWorkerHealthy = true
    workers[0]!.finishExit(0)
    const recovered = await pool.point({
      sessionId: 'chat-recovered',
      operation: { kind: 'metadata' }
    })
    expect(recovered.kind).toBe('metadata')
    expect(workers).toHaveLength(9)
  })

  it('keeps serving on healthy slots at the retiring cap, preserves one warm reader when retiring is saturated, and allows healthy idle exit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const workers: FakePoolWorker[] = []
    let deferHealthyReplies = true
    const deferredHealthyReplies: (() => void)[] = []
    vi.spyOn(readerSpawn, 'spawnJournalSqlReader').mockImplementation(() => {
      const index = workers.length
      const healthy = index < 3 || index === 8
      const worker = new FakePoolWorker({ hangOnTerminate: !healthy })
      if (healthy) {
        worker.on('test:post', (message: JournalSqlReaderRequest) => {
          if (deferHealthyReplies) {
            deferredHealthyReplies.push(() => worker.reply(metadataReply(message.id)))
          } else {
            worker.reply(metadataReply(message.id))
          }
        })
        queueMicrotask(() => worker.reply({ type: 'ready' }))
      }
      workers.push(worker)
      return worker
    })

    const pool = new JournalSqlReaderPool('chat.db', 'orig.db', 'worker.js')
    cleanup.push(async () => {
      for (const worker of workers) {
        worker.finishExit(0)
      }
      await pool.close()
    })

    // Hold 3 healthy slots busy before triggering slots 3..7 to stall and saturate retiring slots.
    const slowReads = [0, 1, 2].map((i) =>
      pool.point({ sessionId: `healthy-${i}`, operation: { kind: 'metadata' } })
    )
    expect(workers).toHaveLength(3)
    await vi.waitFor(() => expect(deferredHealthyReplies).toHaveLength(3))

    for (let hang = 0; hang < 5; hang += 1) {
      const outcome = captureRejection(
        pool.point({
          sessionId: `stalled-${hang}`,
          operation: { kind: 'metadata' }
        })
      )
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await outcome).toBe('journal SQL reader did not open within 10000 ms')
    }
    expect(workers).toHaveLength(8)

    deferHealthyReplies = false
    for (const flush of deferredHealthyReplies.splice(0)) {
      flush()
    }
    await Promise.all(slowReads)

    const burst = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        pool.point({ sessionId: `after-hang-${i}`, operation: { kind: 'metadata' } })
      )
    )
    expect(burst).toHaveLength(6)
    expect(workers).toHaveLength(8)

    // Warm shrink after 120s must keep 1 warm healthy slot while stalled retiring slots remain.
    await vi.advanceTimersByTimeAsync(120_000)
    expect(workers.slice(0, 3).filter((worker) => !worker.terminated)).toHaveLength(1)

    const postShrink = await pool.point({
      sessionId: 'after-warm-shrink',
      operation: { kind: 'metadata' }
    })
    expect(postShrink.kind).toBe('metadata')
    expect(workers).toHaveLength(8)

    // Warm shrink re-armed while retiring saturated headroom, so once stalled slots exit, 120s idle retires the last reader without needing another read.
    await vi.advanceTimersByTimeAsync(120_000)
    expect(workers.slice(0, 3).filter((worker) => !worker.terminated)).toHaveLength(1)
    for (const worker of workers.slice(3, 8)) {
      worker.finishExit(0)
    }
    await vi.advanceTimersByTimeAsync(120_000)
    expect(workers.slice(0, 3).every((worker) => worker.exited)).toBe(true)

    // Healthy pool recovers from 0 slots immediately on the next read.
    const postIdleExit = await pool.point({
      sessionId: 'after-idle-exit',
      operation: { kind: 'metadata' }
    })
    expect(postIdleExit.kind).toBe('metadata')
    expect(workers).toHaveLength(9)
  })

  it('keeps un-exited workers counted when terminate rejects and drains cleanly once they exit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const workers: FakePoolWorker[] = []
    vi.spyOn(readerSpawn, 'spawnJournalSqlReader').mockImplementation(() => {
      const worker = new FakePoolWorker({ rejectOnTerminate: new Error('terminate failed') })
      workers.push(worker)
      return worker
    })

    const pool = new JournalSqlReaderPool('chat.db', 'orig.db', 'worker.js')
    cleanup.push(async () => {
      for (const worker of workers) {
        worker.finishExit(0)
      }
      await pool.close()
    })

    for (let attempt = 0; attempt < 9; attempt += 1) {
      const outcome = captureRejection(
        pool.point({
          sessionId: `reject-term-${attempt}`,
          operation: { kind: 'metadata' }
        })
      )
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await outcome).toBe(
        attempt < 8
          ? 'journal SQL reader did not open within 10000 ms'
          : 'journal SQL reader pool is at capacity (0 active, 8 retiring)'
      )
    }

    expect(workers).toHaveLength(8)
    for (const worker of workers) {
      worker.finishExit(0)
    }
    await expect(pool.close()).resolves.toBeUndefined()
  })

  it('protects an acquiring conversion slot from fork theft, reclaims it when idle, shrinks burst slots down to conversionSlot, and avoids recycleSourceReaders deadlocks', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const workers: FakePoolWorker[] = []
    let deferLegacyCompare = false
    let flushLegacyCompare: (() => void) | undefined
    vi.spyOn(readerSpawn, 'spawnJournalSqlReader').mockImplementation(() => {
      const index = workers.length
      const healthy = index === 0 || index >= 8
      const worker = new FakePoolWorker({ hangOnTerminate: !healthy })
      if (healthy) {
        worker.on('test:post', (message: JournalSqlReaderRequest) => {
          if (message.operation.kind === 'conversion-storage') {
            worker.reply({ type: 'conversion-storage', id: message.id, storage: null })
          } else if (message.operation.kind === 'legacy-compare') {
            const reply = () =>
              worker.reply({ type: 'legacy-compare', id: message.id, result: null })
            if (deferLegacyCompare) {
              flushLegacyCompare = reply
            } else {
              reply()
            }
          } else if (message.operation.kind === 'point') {
            worker.reply(metadataReply(message.id))
          } else if (message.operation.kind === 'fork-prepare') {
            worker.reply({ type: 'fork-prepared', id: message.id })
          } else if (message.operation.kind === 'fork-release') {
            worker.reply({ type: 'released', id: message.id })
          }
        })
        queueMicrotask(() => worker.reply({ type: 'ready' }))
      }
      workers.push(worker)
      return worker
    })

    const pool = new JournalSqlReaderPool('chat.db', 'orig.db', 'worker.js')
    cleanup.push(async () => {
      for (const worker of workers) {
        worker.finishExit(0)
      }
      await pool.close()
    })

    // Occupy conversionSlot on worker 0 and hang workers 1..7 on startup.
    expect(await pool.conversionStorage('chat-1')).toBeNull()
    for (let i = 0; i < 7; i += 1) {
      const outcome = captureRejection(pool.prepareFork(forkInput))
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await outcome).toBe('journal SQL reader did not open within 10000 ms')
    }
    expect(workers).toHaveLength(8)

    // While conversionStorage is acquiring across releaseSourceLease(), prepareFork must NOT steal conversionSlot.
    const inflightConversion = pool.conversionStorage('chat-1')
    await expect(pool.prepareFork(forkInput)).rejects.toThrow(
      'journal SQL reader pool is at capacity (1 active, 7 retiring)'
    )
    expect(await inflightConversion).toBeNull()

    // Once conversionSlot is idle, prepareFork reclaims it cleanly without spawning.
    const forkReader = await pool.prepareFork(forkInput)
    await forkReader.close()
    expect(workers).toHaveLength(8)

    // recycleSourceReaders backs off when stalled retiring readers exist, never deadlocking conversions.
    expect(await pool.recycleSourceReaders()).toBeNull()
    expect(await pool.conversionStorage('chat-1')).toBeNull()

    // Once stalled retiring readers exit, recycleSourceReaders still backs off if compareLegacyChat is acquiring.
    for (const worker of workers.slice(1)) {
      worker.finishExit(0)
    }
    deferLegacyCompare = true
    const comparing = pool.compareLegacyChat('chat-1')
    expect(await pool.recycleSourceReaders()).toBeNull()
    await vi.waitFor(() => expect(flushLegacyCompare).toBeDefined())
    flushLegacyCompare?.()
    expect(await comparing).toBeNull()

    // Burst shrink at 30s retires excess burst slots down to conversionSlot alone (1 warm reader, not 2).
    const burst = await Promise.all([
      pool.point({ sessionId: 'b1', operation: { kind: 'metadata' } }),
      pool.point({ sessionId: 'b2', operation: { kind: 'metadata' } })
    ])
    expect(burst).toHaveLength(2)
    expect(workers.length).toBeGreaterThanOrEqual(9)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(workers.filter((worker) => !worker.terminated)).toHaveLength(1)
    expect(workers[0]!.terminated).toBe(false)

    // If conversionSlot fails while idle alongside a healthy burst slot, 30s burst shrink retires the failed conversionSlot and preserves the healthy slot.
    const burst2 = await Promise.all([
      pool.point({ sessionId: 'b3', operation: { kind: 'metadata' } }),
      pool.point({ sessionId: 'b4', operation: { kind: 'metadata' } })
    ])
    expect(burst2).toHaveLength(2)
    workers[0]!.emit('error', new Error('conversion slot died'))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(workers[0]!.terminated).toBe(true)
    const remainingHealthy = workers.filter((worker) => !worker.terminated)
    expect(remainingHealthy).toHaveLength(1)

    const lease = await pool.recycleSourceReaders()
    expect(lease).not.toBeNull()
    pool.releaseSourceReaders(lease!)
  })

  it('reclaims idle conversionSlot for prepareFork when another slot is busy at capacity', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const workers: FakePoolWorker[] = []
    let flushConversion: (() => void) | undefined
    let flushPoint: (() => void) | undefined
    vi.spyOn(readerSpawn, 'spawnJournalSqlReader').mockImplementation(() => {
      const index = workers.length
      const healthy = index < 2
      const worker = new FakePoolWorker({ hangOnTerminate: !healthy })
      if (healthy) {
        worker.on('test:post', (message: JournalSqlReaderRequest) => {
          if (message.operation.kind === 'conversion-storage') {
            flushConversion = () =>
              worker.reply({ type: 'conversion-storage', id: message.id, storage: null })
          } else if (message.operation.kind === 'point') {
            flushPoint = () => worker.reply(metadataReply(message.id))
          } else if (message.operation.kind === 'fork-prepare') {
            worker.reply({ type: 'fork-prepared', id: message.id })
          } else if (message.operation.kind === 'fork-release') {
            worker.reply({ type: 'released', id: message.id })
          }
        })
        queueMicrotask(() => worker.reply({ type: 'ready' }))
      }
      workers.push(worker)
      return worker
    })

    const pool = new JournalSqlReaderPool('chat.db', 'orig.db', 'worker.js')
    cleanup.push(async () => {
      for (const worker of workers) {
        worker.finishExit(0)
      }
      await pool.close()
    })

    // Hold both worker 0 (conversionSlot) and worker 1 busy so reads 2..7 spawn and stall workers 2..7.
    const inflightConversion = pool.conversionStorage('chat-1')
    await vi.waitFor(() => expect(flushConversion).toBeDefined())
    const slowPoint = pool.point({ sessionId: 'busy-chat', operation: { kind: 'metadata' } })
    await vi.waitFor(() => expect(flushPoint).toBeDefined())

    for (let i = 0; i < 6; i += 1) {
      const outcome = captureRejection(
        pool.point({ sessionId: `stall-${i}`, operation: { kind: 'metadata' } })
      )
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await outcome).toBe('journal SQL reader did not open within 10000 ms')
    }
    expect(workers).toHaveLength(8)

    // Finish conversionStorage so worker 0 (conversionSlot) becomes idle while worker 1 stays busy.
    flushConversion?.()
    expect(await inflightConversion).toBeNull()

    // Worker 1 is still busy with slowPoint while worker 0 (conversionSlot) is idle: prepareFork must reclaim worker 0 immediately.
    const forkReader = await pool.prepareFork(forkInput)
    expect(workers[0]!.posted.some((m) => m.operation.kind === 'fork-prepare')).toBe(true)
    await forkReader.close()
    flushPoint?.()
    await slowPoint
  })
})
