import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isCoalescablePointRead, JournalSqlReaderCoalescing } from './journal-sql-reader-coalescing'
import type {
  JournalSqlReaderOperation,
  JournalSqlReaderReply,
  JournalSqlReaderRequest,
  JournalSqlReaderResult
} from './journal-sql-reader-protocol'
import { JournalSqlReaderPool } from './journal-sql-reader-pool'
import * as readerSpawn from './journal-sql-reader-spawn'

const metadataReply = (id: number, sequence = id): JournalSqlReaderResult => ({
  type: 'point',
  id,
  result: {
    kind: 'metadata',
    cursor: { epoch: 'epoch-1', sequence },
    physicalCursor: { epoch: 'epoch-1', sequence },
    oldestSequence: 0,
    highestFence: 1,
    queueRevision: 'rev-1',
    queueWaitingCount: 0,
    lastActivityAt: sequence * 1000,
    historyOrigin: null
  }
})

const historyReply = (id: number, sequence = id): JournalSqlReaderResult => ({
  type: 'page',
  id,
  result: {
    ok: true,
    page: {
      sessionId: 'chat-1',
      epoch: 'epoch-1',
      direction: 'after',
      window: {
        oldest: null,
        newest: null,
        nextCursor: { epoch: 'epoch-1', sequence }
      },
      items: [],
      removedItemIds: [],
      submissions: [],
      hasOlder: false,
      hasNewer: false
    }
  }
})

class FakeReaderWorker extends EventEmitter {
  onPost?: (message: JournalSqlReaderRequest) => void

  postMessage(message: JournalSqlReaderRequest): void {
    this.onPost?.(message)
  }

  reply(message: JournalSqlReaderReply): void {
    this.emit('message', message)
  }

  ref(): void {}
  unref(): void {}

  async terminate(): Promise<number> {
    this.emit('exit', 0)
    return 0
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('JournalSqlReaderCoalescing', () => {
  it('coalesces identical queued reads before dispatch and detaches once posted', async () => {
    const coalescing = new JournalSqlReaderCoalescing()
    const dispatches: {
      onPosted: () => void
      reply: PromiseWithResolvers<JournalSqlReaderResult>
    }[] = []
    const send = vi.fn((_signal: AbortSignal, onPosted: () => void) => {
      const reply = Promise.withResolvers<JournalSqlReaderResult>()
      dispatches.push({ onPosted, reply })
      return reply.promise
    })

    const queuedWave = Array.from({ length: 20 }, () =>
      coalescing.request('op-window:chat-1', send)
    )
    expect(send).toHaveBeenCalledTimes(1)

    // Detaching right before postMessage guarantees later callers see a fresh snapshot.
    dispatches[0]!.onPosted()
    const afterPost = coalescing.request('op-window:chat-1', send)
    expect(send).toHaveBeenCalledTimes(2)

    dispatches[0]!.reply.resolve(metadataReply(10))
    dispatches[1]!.reply.resolve(metadataReply(11))

    const waveResults = await Promise.all(queuedWave)
    expect(waveResults.every((result) => result === waveResults[0])).toBe(true)
    expect(waveResults[0]).toEqual(metadataReply(10))
    expect(await afterPost).toEqual(metadataReply(11))
  })

  it('keeps shared read alive when one waiter aborts and aborts underlying read once all leave', async () => {
    const coalescing = new JournalSqlReaderCoalescing()
    const signals: AbortSignal[] = []
    const pending: PromiseWithResolvers<JournalSqlReaderResult>[] = []
    const send = vi.fn((signal: AbortSignal, _onPosted: () => void) => {
      signals.push(signal)
      const deferred = Promise.withResolvers<JournalSqlReaderResult>()
      signal.addEventListener('abort', () => deferred.reject(signal.reason), { once: true })
      pending.push(deferred)
      return deferred.promise
    })

    const first = new AbortController()
    const second = new AbortController()
    const p1 = coalescing.request('op:1', send, first.signal)
    const p2 = coalescing.request('op:1', send, second.signal)
    expect(send).toHaveBeenCalledTimes(1)

    first.abort(new Error('first cancelled'))
    await expect(p1).rejects.toThrow('first cancelled')
    expect(signals[0]!.aborted).toBe(false)

    pending[0]!.resolve(metadataReply(5))
    expect(await p2).toEqual(metadataReply(5))

    const a = new AbortController()
    const b = new AbortController()
    const q1 = coalescing.request('op:2', send, a.signal)
    const q2 = coalescing.request('op:2', send, b.signal)
    expect(send).toHaveBeenCalledTimes(2)

    a.abort(new Error('a cancelled'))
    await expect(q1).rejects.toThrow('a cancelled')
    expect(signals[1]!.aborted).toBe(false)

    b.abort(new Error('b cancelled'))
    await expect(q2).rejects.toThrow('b cancelled')
    expect(signals[1]!.aborted).toBe(true)

    // Subsequent identical request starts fresh after full cancellation.
    const q3 = coalescing.request('op:2', send)
    expect(send).toHaveBeenCalledTimes(3)
    pending[2]!.resolve(metadataReply(9))
    expect(await q3).toEqual(metadataReply(9))
  })

  it('routes requestOperation by operation identity and bypasses non-coalescable point reads', async () => {
    const dispatches: {
      operation: JournalSqlReaderOperation
      options: { signal?: AbortSignal; onPosted?: () => void }
      reply: PromiseWithResolvers<JournalSqlReaderResult>
    }[] = []
    const dispatch = vi.fn(
      (
        operation: JournalSqlReaderOperation,
        options: { signal?: AbortSignal; onPosted?: () => void }
      ) => {
        const reply = Promise.withResolvers<JournalSqlReaderResult>()
        dispatches.push({ operation, options, reply })
        return reply.promise
      }
    )
    const coalescing = new JournalSqlReaderCoalescing(dispatch, () => {})

    const pointA: JournalSqlReaderOperation = {
      kind: 'point',
      request: {
        sessionId: 'chat-1',
        operation: { kind: 'operation-window', anchors: { operationIds: ['op-1'] } }
      }
    }
    const pointDifferentChat: JournalSqlReaderOperation = {
      kind: 'point',
      request: {
        sessionId: 'chat-2',
        operation: { kind: 'operation-window', anchors: { operationIds: ['op-1'] } }
      }
    }
    const pointDifferentAnchor: JournalSqlReaderOperation = {
      kind: 'point',
      request: {
        sessionId: 'chat-1',
        operation: { kind: 'operation-window', anchors: { operationIds: ['op-2'] } }
      }
    }
    const historyOp: JournalSqlReaderOperation = {
      kind: 'domain-history',
      request: {
        sessionId: 'chat-1',
        direction: 'after',
        cursor: { epoch: 'epoch-1', sequence: 1 },
        limit: 50
      }
    }

    // Identical point and domain-history reads share one dispatch; distinct chat/anchors do not.
    const pA1 = coalescing.requestOperation(pointA)
    const pA2 = coalescing.requestOperation(pointA)
    const pOtherChat = coalescing.requestOperation(pointDifferentChat)
    const pOtherAnchor = coalescing.requestOperation(pointDifferentAnchor)
    const h1 = coalescing.requestOperation(historyOp)
    const h2 = coalescing.requestOperation(historyOp)
    expect(dispatch).toHaveBeenCalledTimes(4)

    // Once onPosted fires for pointA and historyOp, subsequent identical calls dispatch separately.
    dispatches[0]!.options.onPosted?.()
    dispatches[3]!.options.onPosted?.()
    const pA3 = coalescing.requestOperation(pointA)
    const h3 = coalescing.requestOperation(historyOp)
    expect(dispatch).toHaveBeenCalledTimes(6)

    // Non-coalescable point operations bypass coalescing and pass the caller's signal directly.
    const outlineSignal = new AbortController().signal
    const continuationSignal = new AbortController().signal
    const outlineOp: JournalSqlReaderOperation = {
      kind: 'point',
      request: {
        sessionId: 'chat-1',
        operation: { kind: 'conversation-outline', budgetBytes: 512 }
      }
    }
    const continuationOp: JournalSqlReaderOperation = {
      kind: 'point',
      request: {
        sessionId: 'chat-1',
        operation: {
          kind: 'continuation-context',
          boundary: { beforeFence: 2, excludeSubmission: 'sub-1' }
        }
      }
    }
    const o1 = coalescing.requestOperation(outlineOp, outlineSignal)
    const o2 = coalescing.requestOperation(outlineOp, outlineSignal)
    const c1 = coalescing.requestOperation(continuationOp, continuationSignal)
    const c2 = coalescing.requestOperation(continuationOp, continuationSignal)
    expect(dispatch).toHaveBeenCalledTimes(10)
    expect(dispatches[6]!.options.signal).toBe(outlineSignal)
    expect(dispatches[6]!.options.onPosted).toBeUndefined()
    expect(dispatches[8]!.options.signal).toBe(continuationSignal)
    expect(dispatches[8]!.options.onPosted).toBeUndefined()

    dispatches[0]!.reply.resolve(metadataReply(1))
    dispatches[1]!.reply.resolve(metadataReply(2))
    dispatches[2]!.reply.resolve(metadataReply(3))
    dispatches[3]!.reply.resolve(historyReply(4))
    dispatches[4]!.reply.resolve(metadataReply(5))
    dispatches[5]!.reply.resolve(historyReply(6))
    dispatches[6]!.reply.resolve(metadataReply(7))
    dispatches[7]!.reply.resolve(metadataReply(8))
    dispatches[8]!.reply.resolve(metadataReply(9))
    dispatches[9]!.reply.resolve(metadataReply(10))

    expect(await pA1).toEqual(metadataReply(1))
    expect(await pA2).toEqual(metadataReply(1))
    expect(await pOtherChat).toEqual(metadataReply(2))
    expect(await pOtherAnchor).toEqual(metadataReply(3))
    expect(await h1).toEqual(historyReply(4))
    expect(await h2).toEqual(historyReply(4))
    expect(await pA3).toEqual(metadataReply(5))
    expect(await h3).toEqual(historyReply(6))
    expect(await o1).toEqual(metadataReply(7))
    expect(await o2).toEqual(metadataReply(8))
    expect(await c1).toEqual(metadataReply(9))
    expect(await c2).toEqual(metadataReply(10))
  })

  it('preserves a queued peer on cancellation and gives a later caller a fresh snapshot', async () => {
    const pool = new JournalSqlReaderPool('a.db', 'a.db', 'worker.js')
    const read = (sessionId: string, signal?: AbortSignal) =>
      pool.point({ sessionId, operation: { kind: 'metadata' } }, { signal })
    const blocked = Promise.withResolvers<() => void>()
    let afterPost: ReturnType<typeof read> | undefined
    let sequence = 0
    vi.spyOn(readerSpawn, 'spawnJournalSqlReader').mockImplementation(() => {
      const worker = new FakeReaderWorker()
      worker.onPost = ({ id }) => {
        const reply = metadataReply(id, ++sequence)
        if (sequence === 1) {
          blocked.resolve(() => worker.reply(reply))
          return
        }
        if (sequence === 2) {
          afterPost = read('chat')
        }
        worker.reply(reply)
      }
      queueMicrotask(() => worker.reply({ type: 'ready' }))
      return worker
    })
    try {
      const first = read('blocker')
      const release = await blocked.promise
      const abort = new AbortController()
      const cancelled = read('chat', abort.signal)
      const peer = read('chat')
      abort.abort(new Error('cancelled'))
      const queued = pool.retention()
      release()

      await expect(cancelled).rejects.toThrow('cancelled')
      expect(await first).toMatchObject({ cursor: { sequence: 1 } })
      expect(await peer).toMatchObject({ cursor: { sequence: 2 } })
      expect(await afterPost).toMatchObject({ cursor: { sequence: 3 } })
      expect(queued).toMatchObject({ inFlight: 1, waiting: 1 })
      expect(pool.retention()).toMatchObject({ inFlight: 0, waiting: 0, unconsumed: 0 })
    } finally {
      await pool.close()
    }
  })

  it('excludes side-effecting point operations while allowing pure snapshot operations', () => {
    expect(isCoalescablePointRead({ kind: 'conversation-outline', budgetBytes: 1024 })).toBe(false)
    expect(
      isCoalescablePointRead({
        kind: 'continuation-context',
        boundary: { beforeFence: 2, excludeSubmission: 'sub-1' }
      })
    ).toBe(false)
    expect(
      isCoalescablePointRead({ kind: 'operation-window', anchors: { operationIds: ['a'] } })
    ).toBe(true)
    expect(isCoalescablePointRead({ kind: 'metadata' })).toBe(true)
    expect(isCoalescablePointRead({ kind: 'latest-stop' })).toBe(true)
  })
})
