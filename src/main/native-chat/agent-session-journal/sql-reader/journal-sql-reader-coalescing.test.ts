import { afterEach, describe, expect, it, vi } from 'vitest'
import { JournalSqlReaderCoalescing } from './journal-sql-reader-coalescing'
import type { JournalSqlReaderResult } from '../journal-sql-reader-protocol'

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
})
