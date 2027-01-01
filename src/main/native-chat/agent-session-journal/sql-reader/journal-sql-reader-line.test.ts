import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { JournalSqlReaderPool } from '../journal-sql-reader-pool'
import { AgentSessionJournalError } from '../writing/journal-write-guards'
import type {
  JournalSqlReaderClose,
  JournalSqlReaderReply,
  JournalSqlReaderRequest,
  JournalSqlReaderResult
} from '../journal-sql-reader-protocol'
import { setJournalSqlReaderSpawner, type JournalSqlReaderWorker } from './journal-sql-reader-spawn'

class FakeReaderWorker extends EventEmitter {
  readonly posted: JournalSqlReaderRequest[] = []

  postMessage(message: JournalSqlReaderRequest | JournalSqlReaderClose): void {
    if ('type' in message) {
      this.emit('exit', 0)
      return
    }
    this.posted.push(message)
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

const metadataRead = (sessionId: string) => ({
  sessionId,
  operation: { kind: 'metadata' as const }
})

let pools: JournalSqlReaderPool[] = []

function createPoolWithFakeWorkers() {
  const workers: FakeReaderWorker[] = []
  setJournalSqlReaderSpawner(() => {
    const worker = new FakeReaderWorker()
    workers.push(worker)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeReaderWorker implements the HostedWorkerThread surface used by ReaderSlot.
    return worker as unknown as JournalSqlReaderWorker
  })
  const pool = new JournalSqlReaderPool('a.db', 'a.db', 'worker.js')
  pools.push(pool)
  return { pool, workers }
}

afterEach(async () => {
  await Promise.all(pools.map((pool) => pool.close()))
  pools = []
})

describe('JournalSqlReaderLine', () => {
  it('answers waiting reads on the first free reader even if a starting reader never opens or fails to start', async () => {
    const { pool, workers } = createPoolWithFakeWorkers()

    // Warm reader 0 with an initial read.
    const r1 = pool.point(metadataRead('chat-1'))
    expect(workers).toHaveLength(1)
    workers[0]!.reply({ type: 'ready' })
    await vi.waitFor(() => expect(workers[0]!.posted).toHaveLength(1))

    // Enqueue r2 while reader 0 is busy: reader 1 starts, but never emits ready.
    const r2 = pool.point(metadataRead('chat-2'))
    expect(workers).toHaveLength(2)

    // Reader 0 finishes r1 and immediately serves r2 while reader 1 is still starting.
    workers[0]!.reply(metadataReply(workers[0]!.posted[0]!.id, 1))
    expect(await r1).toMatchObject({ kind: 'metadata', cursor: { sequence: 1 } })

    await vi.waitFor(() => expect(workers[0]!.posted).toHaveLength(2))
    expect(workers[1]!.posted).toHaveLength(0)
    workers[0]!.reply(metadataReply(workers[0]!.posted[1]!.id, 2))
    expect(await r2).toMatchObject({ kind: 'metadata', cursor: { sequence: 2 } })

    // Start failure on reader 1 while reader 0 is open must fail nothing; reader 0 drains r4 next.
    const r3 = pool.point(metadataRead('chat-3'))
    await vi.waitFor(() => expect(workers[0]!.posted).toHaveLength(3))
    const r4 = pool.point(metadataRead('chat-4'))
    expect(workers).toHaveLength(2)

    workers[1]!.emit('error', new Error('reader 1 failed to start'))
    workers[0]!.reply(metadataReply(workers[0]!.posted[2]!.id, 3))
    expect(await r3).toMatchObject({ kind: 'metadata', cursor: { sequence: 3 } })

    await vi.waitFor(() => expect(workers[0]!.posted).toHaveLength(4))
    workers[0]!.reply(metadataReply(workers[0]!.posted[3]!.id, 4))
    expect(await r4).toMatchObject({ kind: 'metadata', cursor: { sequence: 4 } })

    // Two cold starts: read 1 is given up and the second start fails; the first start still answers read 2.
    const cold = createPoolWithFakeWorkers()
    const cancel = new AbortController()
    const first = cold.pool.point(metadataRead('cold-1'), { signal: cancel.signal })
    const second = cold.pool.point(metadataRead('cold-2'))
    expect(cold.workers).toHaveLength(2)
    cancel.abort(new Error('first cancelled'))
    await expect(first).rejects.toThrow('first cancelled')
    cold.workers[1]!.emit('error', new Error('second cold start failed'))
    cold.workers[0]!.reply({ type: 'ready' })
    await vi.waitFor(() => expect(cold.workers[0]!.posted).toHaveLength(1))
    cold.workers[0]!.reply(metadataReply(cold.workers[0]!.posted[0]!.id, 5))
    expect(await second).toMatchObject({ kind: 'metadata', cursor: { sequence: 5 } })
  })

  it('isolates a live reader crash to its active read and drops aborted or closed waiting reads', async () => {
    const { pool, workers } = createPoolWithFakeWorkers()

    // Fill all four open readers with one active read each, then queue r5 and an abortable r6.
    const active = ['c1', 'c2', 'c3', 'c4'].map((id) => pool.point(metadataRead(id)))
    expect(workers).toHaveLength(4)
    for (const worker of workers) {
      worker.reply({ type: 'ready' })
    }
    await vi.waitFor(() => expect(workers.every((w) => w.posted.length === 1)).toBe(true))

    const r5 = pool.point(metadataRead('c5'))
    const cancel = new AbortController()
    const r6 = pool.point(metadataRead('c6'), { signal: cancel.signal })
    const r7 = pool.point(metadataRead('c7'))

    // Aborting r6 removes it from the waiting line immediately without posting to any worker.
    cancel.abort(new Error('caller cancelled'))
    await expect(r6).rejects.toThrow('caller cancelled')

    // Reader 0 crashes mid-read: only its active read (active[0]) fails; r5 runs on reader 1 next.
    workers[0]!.emit('error', new Error('reader 0 died'))
    await expect(active[0]).rejects.toThrow('reader 0 died')

    workers[1]!.reply(metadataReply(workers[1]!.posted[0]!.id, 20))
    expect(await active[1]).toMatchObject({ kind: 'metadata', cursor: { sequence: 20 } })
    await vi.waitFor(() => expect(workers[1]!.posted).toHaveLength(2))
    workers[1]!.reply(metadataReply(workers[1]!.posted[1]!.id, 50))
    expect(await r5).toMatchObject({ kind: 'metadata', cursor: { sequence: 50 } })

    // r7 now runs on reader 1 while readers 2 and 3 stay busy and reader 4 is still opening.
    await vi.waitFor(() => expect(workers[1]!.posted).toHaveLength(3))
    const r8 = pool.point(metadataRead('c8'))
    expect(pool.retention().waiting).toBe(1)

    // Closing the pool fails waiting reads in the line with code `journal_closed`.
    const closed = pool.close()
    await expect(r8).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof AgentSessionJournalError && error.code === 'journal_closed'
    )
    await expect(r7).rejects.toThrow()
    await expect(active[2]).rejects.toThrow()
    await expect(active[3]).rejects.toThrow()
    await closed
  })

  it('fails a waiting read when a conversion holds the only open reader and the second start fails', async () => {
    const { pool, workers } = createPoolWithFakeWorkers()

    // Conversion opens and holds the only open reader while paused between pages.
    const preparing = pool.prepareConversion('conv-1')
    await vi.waitFor(() => expect(workers).toHaveLength(1))
    workers[0]!.reply({ type: 'ready' })
    await vi.waitFor(() => expect(workers[0]!.posted).toHaveLength(1))
    workers[0]!.reply({
      type: 'prepared',
      id: workers[0]!.posted[0]!.id,
      conversion: {
        sessionId: 'conv-1',
        workspaceId: 'ws-1',
        epoch: 'epoch-1',
        head: {
          lastSequence: 0,
          highestFence: 0,
          contextBoundary: 0,
          lastActivityAt: 0,
          derivedTurnItemId: null,
          historyOrigin: null,
          queuePauseMarks: { latestStop: null, resumedSequence: 0, reopenedSequence: 0 },
          queueFailureBoundary: 0
        }
      }
    })
    const conversion = await preparing

    // A chat read starts a second reader, which fails to start while the conversion holds reader 0.
    const read = pool.point(metadataRead('chat-1'))
    expect(workers).toHaveLength(2)
    workers[1]!.emit('error', new Error('second start failed'))
    await expect(read).rejects.toThrow('second start failed')

    const closing = conversion!.close()
    await vi.waitFor(() => expect(workers[0]!.posted).toHaveLength(2))
    workers[0]!.reply({ type: 'released', id: workers[0]!.posted[1]!.id })
    await closing
  })
})
