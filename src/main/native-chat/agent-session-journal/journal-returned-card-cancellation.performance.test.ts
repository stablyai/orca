import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { SqlJournalQueuedMessages } from './journal-sql-queued-messages'
import { JournalSqlReaderPool } from './journal-sql-reader-pool'
import type { JournalSqlReaderReply, JournalSqlReaderRequest } from './journal-sql-reader-protocol'
import { journalSqlReads } from './journal-sql-reads'

const workers: HeldJournalWorker[] = []

class HeldJournalWorker extends EventEmitter {
  readonly reads: JournalSqlReaderRequest[] = []

  postMessage(request: JournalSqlReaderRequest): void {
    this.reads.push(request)
  }

  ref(): void {}
  unref(): void {}

  async terminate(): Promise<number> {
    this.emit('exit', 0)
    return 0
  }

  returnNext(): void {
    const request = this.reads.shift()!
    this.emit('message', {
      type: 'point',
      id: request.id,
      result: { kind: 'queue', result: { kind: 'returned', cards: [] } }
    } satisfies JournalSqlReaderReply)
  }
}

vi.mock('./journal-sql-reader-spawn', () => ({
  spawnJournalSqlReader: () => {
    const worker = new HeldJournalWorker()
    workers.push(worker)
    queueMicrotask(() => worker.emit('message', { type: 'ready' }))
    return worker
  }
}))

const drained = () => new Promise<void>((resolve) => setImmediate(resolve))

it.each([100, 1000])(
  'withdraws %i cancelled returned-card reads per round from the reader pool',
  async (owners) => {
    workers.length = 0
    const pool = new JournalSqlReaderPool(':memory:', ':memory:', 'held-worker')
    const read = (sessionId: string, signal: AbortSignal) => {
      const sql = journalSqlReads(pool, sessionId)
      const queued = new SqlJournalQueuedMessages(
        {
          read: (operation, requestSignal) => sql.queue(operation, requestSignal),
          write: async () => {
            throw new Error('a read must not write')
          },
          edit: async () => {
            throw new Error('a read must not edit')
          }
        },
        () => null,
        () => 0,
        'fixture'
      )
      return waitForPromiseWithSignal(queued.returned(signal), signal)
    }
    try {
      for (let round = 0; round < 2; round += 1) {
        const controllers = Array.from({ length: owners }, () => new AbortController())
        const deliveries = controllers.map((controller, index) =>
          read(`chat-${index}`, controller.signal).catch((error: unknown) => error)
        )
        await drained()
        expect(pool.retention().inFlight).toBe(8)
        expect(pool.retention().waiting).toBe(owners - (round === 0 ? 8 : 0))
        for (const controller of controllers) {
          controller.abort()
        }
        const results = await Promise.all(deliveries)
        expect(
          results.every((result) => result instanceof DOMException && result.name === 'AbortError')
        ).toBe(true)
        await drained()
        expect(pool.retention().waiting).toBe(0)
        expect(workers.reduce((total, worker) => total + worker.reads.length, 0)).toBe(8)
      }
      const successor = read('successor', new AbortController().signal)
      await drained()
      for (const worker of workers) {
        worker.returnNext()
        worker.returnNext()
      }
      await drained()
      const winner = workers.find((worker) => worker.reads.length === 1)!
      expect(winner.reads[0]!.operation).toMatchObject({
        kind: 'point',
        request: { sessionId: 'successor' }
      })
      winner.returnNext()
      await expect(successor).resolves.toEqual([])
    } finally {
      await pool.close()
    }
  }
)
