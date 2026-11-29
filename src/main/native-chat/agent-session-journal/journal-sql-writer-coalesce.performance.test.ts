// Perf contract: live telemetry on 1.4.283-hourly showed `orca-journal-sql-writer` handling
// 24,581 sends in 22m (19-27 writes/sec) against a 26.16 GB `agent-session-domain.db` (WAL
// hitting 29,831 frames / 117 MB) with `max_round_trip_ms: 5,146 ms` and `max_wait_ms: 4,378 ms`.
// Because the writer drained immediately via `setImmediate` with no micro-batch coalesce window,
// concurrent streaming `steps` writes committed in tiny batches of 1-6 (each paying its own
// BEGIN IMMEDIATE + SAVEPOINT + COMMIT + PRAGMA wal_checkpoint(NOOP)), while a 16 MB page cache
// (`cache_size = -16384` = 0.06% of DB size) evicted hot B-tree pages across 77 concurrent chats.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import { JournalSqlBatch } from './journal-sql-batch'
import { message } from './journal-sql-message.test-fixture'
import type { JournalSqlRequest } from './journal-sql-protocol'
import { prepareJournalSqlRequest } from './journal-sql-ready-batch'
import { JournalSqlWriterQueue } from './journal-sql-writer-queue'
import {
  JOURNAL_SQL_COALESCE_WINDOW_MS,
  JOURNAL_SQL_WRITER_CACHE_SIZE_KIB,
  JournalSqlWriterScheduler
} from './journal-sql-writer-scheduler'
import { JournalSqlQueueClock } from './journal-sql-writer-timing'

const databases: Database.Database[] = []

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const db of databases.splice(0)) {
    db.close()
  }
})

function streamStepsRequest(
  id: number,
  options: { sessionId?: string; steps?: number; bytes?: number; urgent?: true } = {}
): JournalSqlRequest {
  const stepCount = options.steps ?? 1
  const reservedBytes = options.bytes ?? 2 * 1024
  return prepareJournalSqlRequest(id, {
    type: 'write',
    command: {
      target: {
        sessionId: options.sessionId ?? `session-${id}`,
        epoch: 'epoch-1',
        ownerToken: 'owner-1'
      },
      operation: {
        kind: 'steps',
        steps: Array.from({ length: stepCount }, () => ({
          kind: 'resolved-item',
          reservedBytes,
          resolution: { ...message(`chunk-${id}`), kind: 'text-snapshot' },
          options: { fence: 1, turnScope: { kind: 'thread' } }
        }))
      },
      savedAt: 100,
      ...(options.urgent ? { urgent: true } : {})
    }
  })
}

function createWriterHarness() {
  const db = new Database(':memory:')
  databases.push(db)
  db.exec('CREATE TABLE writes (id INTEGER PRIMARY KEY, batch_index INTEGER NOT NULL)')

  let beginCount = 0
  let commitCount = 0
  const batchSizes: number[] = []
  const committedBatches: number[][] = []
  let activeDrain = Promise.resolve()

  const rawExec = db.exec.bind(db)
  vi.spyOn(db, 'exec').mockImplementation((sql) => {
    if (sql === 'BEGIN IMMEDIATE') {
      beginCount++
    } else if (sql === 'COMMIT') {
      commitCount++
    }
    rawExec(sql)
  })

  const batch = new JournalSqlBatch(db)
  const queue = new JournalSqlWriterQueue()
  const clock = new JournalSqlQueueClock(() => ({ bulk: 0, urgent: 0 }))

  const scheduler = new JournalSqlWriterScheduler({
    canDrain: () => queue.size > 0,
    canCoalesce: () => queue.canCoalesce(),
    headReceivedAt: () => {
      const head = queue.peek()
      return head ? clock.receivedAt(head.id) : undefined
    },
    onDrain: async () => {
      const run = (async () => {
        const pending = queue.take()
        const batchIndex = batchSizes.length + 1
        await batch.run(pending, (request) => {
          db.prepare('INSERT INTO writes VALUES (?, ?)').run(request.id, batchIndex)
          return request.id
        })
        batchSizes.push(pending.length)
        committedBatches.push(pending.map((request) => request.id))
        for (const request of pending) {
          clock.forget(request.id)
        }
      })()
      activeDrain = run
      await run
    }
  })

  const enqueue = (request: JournalSqlRequest) => {
    clock.receive(request.id)
    queue.push(request)
    scheduler.schedule()
  }

  const promote = (sessionId: string) => {
    if (queue.promote(sessionId)) {
      scheduler.schedule()
    }
  }

  const flushImmediate = async () => {
    await vi.advanceTimersByTimeAsync(0)
    await activeDrain
    await Promise.resolve()
    // @sinonjs/fake-timers assigns callAt = now + 1 to any setImmediate scheduled while
    // clock.duringTick is still true (re-armed in runDrain's finally before tickAsync unwinds).
    for (let step = 0; step < 5 && scheduler.isActive && !queue.canCoalesce(); step++) {
      await vi.advanceTimersByTimeAsync(1)
      await activeDrain
      await Promise.resolve()
    }
  }

  return {
    db,
    queue,
    scheduler,
    enqueue,
    promote,
    stats: () => ({ beginCount, commitCount, batchSizes, committedBatches }),
    settle: () => activeDrain,
    flushImmediate
  }
}

describe('journal SQL writer micro-batch coalescing and cache sizing performance contract', () => {
  it('coalesces 20 rapid streaming steps writes arriving within 10 ms into 1 SQLite transaction', async () => {
    const harness = createWriterHarness()

    for (let id = 1; id <= 20; id++) {
      harness.enqueue(streamStepsRequest(id))
      if (id < 20) {
        await vi.advanceTimersByTimeAsync(0.5)
      }
    }

    // At t = 9.5 ms (< 16 ms coalesce window), no SQLite transaction has committed yet.
    expect(harness.stats().beginCount).toBe(0)
    expect(harness.stats().commitCount).toBe(0)

    await vi.advanceTimersByTimeAsync(JOURNAL_SQL_COALESCE_WINDOW_MS)
    await harness.settle()

    expect(harness.stats().beginCount).toBe(1)
    expect(harness.stats().commitCount).toBe(1)
    expect(harness.stats().batchSizes).toEqual([20])
    expect(harness.db.prepare('SELECT COUNT(*) AS count FROM writes').get()).toEqual({ count: 20 })
  })

  const barrierCases: { label: string; barrier: JournalSqlRequest }[] = [
    { label: 'effects', barrier: { id: 100, command: { type: 'effects', effects: [] } } },
    {
      label: 'maintenance',
      barrier: {
        id: 100,
        command: {
          type: 'maintenance',
          operation: { kind: 'projection-state', sessionId: 'barrier-session' }
        }
      }
    },
    { label: 'close', barrier: { id: 100, command: { type: 'close' } } },
    {
      label: 'non-steps write',
      barrier: prepareJournalSqlRequest(100, {
        type: 'write',
        command: {
          target: { sessionId: 'barrier-session', epoch: 'epoch-1', ownerToken: 'owner-1' },
          operation: { kind: 'open' },
          savedAt: 100
        }
      })
    },
    {
      label: 'lifecycle step write',
      barrier: prepareJournalSqlRequest(100, {
        type: 'write',
        command: {
          target: { sessionId: 'barrier-session', epoch: 'epoch-1', ownerToken: 'owner-1' },
          operation: {
            kind: 'steps',
            steps: [
              {
                kind: 'lifecycle',
                reservedBytes: 1024,
                input: { settlementId: 'turn-end-1', fence: 1, mutations: [] }
              }
            ]
          },
          savedAt: 100
        }
      })
    },
    {
      label: 'urgent write',
      barrier: streamStepsRequest(100, { sessionId: 'urgent-session', urgent: true })
    }
  ]

  it.each(barrierCases)(
    'cancels the coalesce timer and drains immediately when a $label barrier arrives',
    async ({ label, barrier }) => {
      const harness = createWriterHarness()
      for (let id = 1; id <= 5; id++) {
        harness.enqueue(streamStepsRequest(id))
      }
      await vi.advanceTimersByTimeAsync(2)
      expect(harness.stats().commitCount).toBe(0)

      const barrierAt = performance.now()
      harness.enqueue(barrier)
      // Pending batch flushes on setImmediate, then barrier drains immediately without waiting
      // for the 16 ms coalesce window (<= 1 ms covers fake-timers' duringTick +1 on re-armed setImmediate).
      await harness.flushImmediate()
      expect(performance.now() - barrierAt).toBeLessThanOrEqual(1)

      if (label === 'urgent write') {
        // Urgent runs ahead of bulk immediately; bulk drains after the coalesce window.
        expect(harness.stats().committedBatches).toEqual([[100]])
        await vi.advanceTimersByTimeAsync(JOURNAL_SQL_COALESCE_WINDOW_MS)
        await harness.settle()
        expect(harness.stats().committedBatches).toEqual([[100], [1, 2, 3, 4, 5]])
      } else {
        expect(harness.stats().committedBatches).toEqual([[1, 2, 3, 4, 5], [100]])
      }
    }
  )

  it('cancels the coalesce timer immediately when a queued streaming chat is promoted to urgent', async () => {
    const harness = createWriterHarness()
    harness.enqueue(streamStepsRequest(1, { sessionId: 'chat-a' }))
    harness.enqueue(streamStepsRequest(2, { sessionId: 'chat-b' }))
    await vi.advanceTimersByTimeAsync(2)
    expect(harness.stats().commitCount).toBe(0)

    harness.promote('chat-b')
    await vi.advanceTimersByTimeAsync(0)
    await harness.settle()

    expect(harness.stats().committedBatches).toEqual([[2]])
  })

  it('drains immediately without waiting when batch cap, byte cap, or repeated session is hit', async () => {
    const capHarness = createWriterHarness()
    for (let id = 1; id <= 64; id++) {
      capHarness.enqueue(streamStepsRequest(id))
    }
    await vi.advanceTimersByTimeAsync(0)
    await capHarness.settle()
    expect(capHarness.stats().batchSizes).toEqual([64])

    const duplicateHarness = createWriterHarness()
    duplicateHarness.enqueue(streamStepsRequest(1, { sessionId: 'same-chat' }))
    duplicateHarness.enqueue(streamStepsRequest(2, { sessionId: 'same-chat' }))
    await vi.advanceTimersByTimeAsync(0)
    await duplicateHarness.settle()
    expect(duplicateHarness.stats().committedBatches).toEqual([[1]])

    const byteHarness = createWriterHarness()
    byteHarness.enqueue(streamStepsRequest(1, { bytes: 300 * 1024 }))
    await vi.advanceTimersByTimeAsync(0)
    await byteHarness.settle()
    expect(byteHarness.stats().committedBatches).toEqual([[1]])
  })

  it('does not add extra coalesce wait when the head request already waited out the window', async () => {
    const harness = createWriterHarness()
    let releaseFirstDrain: (() => void) | undefined
    const queue = new JournalSqlWriterQueue()
    const clock = new JournalSqlQueueClock(() => ({ bulk: 0, urgent: 0 }))
    const drained: number[][] = []
    const scheduler = new JournalSqlWriterScheduler({
      canDrain: () => queue.size > 0,
      canCoalesce: () => queue.canCoalesce(),
      headReceivedAt: () => {
        const head = queue.peek()
        return head ? clock.receivedAt(head.id) : undefined
      },
      onDrain: async () => {
        const taken = queue.take()
        if (drained.length === 0) {
          await new Promise<void>((resolve) => {
            releaseFirstDrain = resolve
          })
        }
        drained.push(taken.map((request) => request.id))
        for (const request of taken) {
          clock.forget(request.id)
        }
      }
    })

    const first = { id: 1, command: { type: 'effects' as const, effects: [] } }
    clock.receive(first.id)
    queue.push(first)
    scheduler.schedule()
    await vi.advanceTimersByTimeAsync(0)

    const queued = streamStepsRequest(2)
    clock.receive(queued.id)
    queue.push(queued)
    scheduler.schedule()

    // While drain #1 ran for longer than the coalesce window, request #2 already waited 25 ms.
    await vi.advanceTimersByTimeAsync(25)
    releaseFirstDrain?.()
    await vi.advanceTimersByTimeAsync(0)

    expect(drained).toEqual([[1], [2]])
    harness.scheduler.clear()
  })

  it('budgets a 64 MiB SQLite page cache for the single journal SQL writer', () => {
    expect(JOURNAL_SQL_WRITER_CACHE_SIZE_KIB).toBe(-65536)
    const db = new Database(':memory:')
    databases.push(db)
    db.pragma(`cache_size = ${JOURNAL_SQL_WRITER_CACHE_SIZE_KIB}`)
    expect(Number(db.pragma('cache_size', { simple: true }))).toBe(-65536)
  })
})
