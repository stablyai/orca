import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isCoalescablePointRead, JournalSqlReaderCoalescing } from './journal-sql-reader-coalescing'
import { JournalReaderAdmission } from './journal-sql-reader-admission'
import type {
  JournalSqlReaderOperation,
  JournalSqlReaderReply,
  JournalSqlReaderRequest,
  JournalSqlReaderResult
} from '../journal-sql-reader-protocol'
import { ReaderSlot } from './journal-sql-reader-slot'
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
  readonly posted: JournalSqlReaderRequest[] = []
  onPost?: (message: JournalSqlReaderRequest) => void

  postMessage(message: JournalSqlReaderRequest): void {
    this.posted.push(message)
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

  it('invokes ReaderSlot onPosted synchronously before worker.postMessage so post-dispatch reads detach', async () => {
    const worker = new FakeReaderWorker()
    vi.spyOn(readerSpawn, 'spawnJournalSqlReader').mockReturnValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeReaderWorker implements the HostedWorkerThread event/postMessage surface exercised by ReaderSlot.
      worker as unknown as readerSpawn.JournalSqlReaderWorker
    )

    const slot = new ReaderSlot('a.db', 'a.db', 'worker.js', new JournalReaderAdmission(1))
    try {
      const order: string[] = []
      let postDispatchRead: Promise<JournalSqlReaderResult> | undefined
      const coalescing = new JournalSqlReaderCoalescing(
        (operation, options) =>
          slot.request(operation, {
            ...options,
            onPosted: () => {
              order.push('onPosted')
              options.onPosted?.()
            }
          }),
        () => {}
      )

      const op: JournalSqlReaderOperation = {
        kind: 'point',
        request: { sessionId: 'chat-1', operation: { kind: 'metadata' } }
      }
      worker.onPost = (message) => {
        order.push(`postMessage:${message.id}`)
        // Trigger a 3rd identical read synchronously during postMessage: it must NOT join the posted one.
        if (message.id === 2) {
          postDispatchRead = coalescing.requestOperation(op)
        }
      }

      // Occupy the single admission slot so the coalesced pair waits in admission first.
      const blocker = slot.request({
        kind: 'point',
        request: { sessionId: 'blocker', operation: { kind: 'metadata' } }
      })
      const r1 = coalescing.requestOperation(op)
      const r2 = coalescing.requestOperation(op)

      worker.reply({ type: 'ready' })
      await vi.waitFor(() => expect(worker.posted).toHaveLength(1))
      expect(worker.posted[0]!.id).toBe(1)

      // Complete blocker so the coalesced pair is admitted and posted once.
      worker.reply(metadataReply(1, 100))
      expect(await blocker).toEqual(metadataReply(1, 100))

      await vi.waitFor(() => expect(worker.posted).toHaveLength(2))
      expect(order).toEqual(['postMessage:1', 'onPosted', 'postMessage:2'])

      worker.reply(metadataReply(2, 200))
      expect(await r1).toEqual(metadataReply(2, 200))
      expect(await r2).toEqual(metadataReply(2, 200))

      await vi.waitFor(() => expect(worker.posted).toHaveLength(3))
      expect(order).toEqual([
        'postMessage:1',
        'onPosted',
        'postMessage:2',
        'onPosted',
        'postMessage:3'
      ])
      worker.reply(metadataReply(3, 300))
      expect(await postDispatchRead).toEqual(metadataReply(3, 300))
    } finally {
      await slot.close()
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
