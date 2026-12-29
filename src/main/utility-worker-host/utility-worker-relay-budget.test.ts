import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  UTILITY_WORKER_RELAY_HOLD_LIMIT_MS,
  UtilityWorkerRelayBudget
} from './utility-worker-relay-budget'
import type { UtilityWorkerHostRequest } from './utility-worker-host-protocol'

const electronMock = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  class FakePort extends EventEmitter {
    peer?: FakePort
    closed = false
    start(): void {}
    close(): void {
      if (this.closed) {
        return
      }
      this.closed = true
      this.peer?.emit('close')
    }
    postMessage(data: unknown): void {
      if (!this.closed) {
        this.peer?.emit('message', { data })
      }
    }
  }
  class FakeUtilityChild extends EventEmitter {
    readers = new Map<number, FakePort>()
    budget = new UtilityWorkerRelayBudget(
      (id, bytes, seq) => {
        const json = Buffer.from(bytes).toString()
        this.readers.get(id)!.postMessage({ type: 'json-message', json, more: false, seq })
      },
      () => {
        throw new Error('unexpected relay expiry')
      }
    )
    killed = false
    stderr = new EventEmitter()
    postMessage(message: UtilityWorkerHostRequest, ports: FakePort[]): void {
      if (message.type === 'spawn') {
        this.readers.set(message.id, ports[0]!)
      } else if (message.type === 'budget') {
        this.budget.setLimit(message.bytes)
      } else if ('seqs' in message) {
        this.budget.ackBatch(message.seqs)
      } else {
        this.budget.ack(message.seq)
      }
    }
    kill(): boolean {
      this.killed = true
      return true
    }
  }
  const children: FakeUtilityChild[] = []
  return {
    FakePort,
    FakeUtilityChild,
    children,
    appEmitter: new EventEmitter()
  }
})

vi.mock('electron', () => ({
  app: electronMock.appEmitter,
  utilityProcess: {
    fork: () => {
      const child = new electronMock.FakeUtilityChild()
      electronMock.children.push(child)
      return child
    }
  },
  MessageChannelMain: class {
    port1 = new electronMock.FakePort()
    port2 = new electronMock.FakePort()
    constructor() {
      this.port1.peer = this.port2
      this.port2.peer = this.port1
    }
  }
}))

afterEach(() => {
  electronMock.children.length = 0
  electronMock.appEmitter.removeAllListeners()
})

describe('UtilityWorkerRelayBudget batched ack accounting', () => {
  it('returns the relay budget to exact 0 after 1,000 replies acked in batches and singles', () => {
    const relayed: { id: number; bytes: number; seq: number | undefined }[] = []
    const expired: number[] = []
    const budget = new UtilityWorkerRelayBudget(
      (id, bytes, seq) => relayed.push({ id, bytes: bytes.byteLength, seq }),
      (id) => expired.push(id)
    )
    budget.setLimit(128)

    const totalReplies = 1_000
    const batchSize = 10
    let ackCursor = 0
    for (let i = 0; i < totalReplies; i += 1) {
      budget.offer(1, new Uint8Array(64))
      if (relayed.length - ackCursor >= 2) {
        const batch: number[] = []
        while (ackCursor < relayed.length && batch.length < batchSize) {
          const seq = relayed[ackCursor++]!.seq
          if (seq !== undefined) {
            batch.push(seq)
          }
        }
        // Mix single acks, batched acks, and duplicate/unknown seqs.
        if (i % 25 === 0 && batch.length > 0) {
          for (const seq of batch) {
            budget.ack(seq)
          }
        } else {
          budget.ackBatch([...batch, batch[0] ?? 999_999, 999_999])
        }
      }
    }
    // Ack all remaining relayed replies in one final batch.
    const remaining: number[] = []
    while (ackCursor < relayed.length) {
      const seq = relayed[ackCursor++]!.seq
      if (seq !== undefined) {
        remaining.push(seq)
      }
    }
    budget.ackBatch(remaining)

    expect(expired).toEqual([])
    expect(relayed).toHaveLength(totalReplies)

    // Prove outstanding === 0: a full-budget (128 B) reply relays immediately; a second 64 B reply
    // waits until that 128 B reply is acked, then relays immediately.
    budget.offer(1, new Uint8Array(128))
    expect(relayed).toHaveLength(totalReplies + 1)
    const fullSeq = relayed.at(-1)!.seq!
    budget.offer(1, new Uint8Array(64))
    expect(relayed).toHaveLength(totalReplies + 1)
    budget.ackBatch([fullSeq])
    expect(relayed).toHaveLength(totalReplies + 2)
  })

  it('meters per-worker budgets independently from unbudgeted siblings and expires missed acks', () => {
    vi.useFakeTimers()
    try {
      let nowMs = 0
      const relayed: { id: number; bytes: number; seq: number | undefined }[] = []
      const expired: number[] = []
      const budget = new UtilityWorkerRelayBudget(
        (id, bytes, seq) => relayed.push({ id, bytes: bytes.byteLength, seq }),
        (id) => expired.push(id),
        () => nowMs
      )

      budget.setWorkerLimit(1, 128)
      budget.setWorkerLimit(3, 128)

      // Worker 1 fills its own 128 B budget; its second reply waits for an ack.
      budget.offer(1, new Uint8Array(128))
      budget.offer(1, new Uint8Array(64))
      expect(relayed).toEqual([{ id: 1, bytes: 128, seq: 1 }])

      // Unbudgeted sibling worker 2 relays immediately without a seq/ack cycle.
      budget.offer(2, new Uint8Array(512))
      budget.offer(2, new Uint8Array(512))
      expect(relayed.slice(1)).toEqual([
        { id: 2, bytes: 512, seq: undefined },
        { id: 2, bytes: 512, seq: undefined }
      ])

      // Another per-worker budgeted sibling (worker 3) is not blocked behind worker 1.
      budget.offer(3, new Uint8Array(64))
      budget.offer(3, new Uint8Array(64))
      expect(relayed.slice(3)).toEqual([
        { id: 3, bytes: 64, seq: 2 },
        { id: 3, bytes: 64, seq: 3 }
      ])

      // Acking worker 1 releases its held reply; acking both returns worker 1 to 0 outstanding.
      budget.ack(1)
      expect(relayed.at(-1)).toEqual({ id: 1, bytes: 64, seq: 4 })
      budget.ackBatch([4, 2, 3])

      // Missed-ack path: worker 1 fills its budget and never gets acked; hold limit expires it
      // and flushes its follower without affecting unbudgeted worker 2.
      budget.offer(1, new Uint8Array(128))
      budget.offer(1, new Uint8Array(64))
      let exitedAfterDrop = false
      budget.after(1, () => {
        exitedAfterDrop = true
      })
      nowMs = UTILITY_WORKER_RELAY_HOLD_LIMIT_MS
      vi.advanceTimersByTime(UTILITY_WORKER_RELAY_HOLD_LIMIT_MS)
      expect(expired).toEqual([1])
      expect(exitedAfterDrop).toBe(true)

      budget.offer(2, new Uint8Array(256))
      expect(relayed.at(-1)).toEqual({ id: 2, bytes: 256, seq: undefined })
    } finally {
      vi.useRealTimers()
    }
  })
})

const initFailure = {
  type: 'error',
  error: { name: 'Error', code: 'ERR_WORKER_INIT_FAILED', message: 'EINVAL' }
}

async function readerHost() {
  const { UtilityWorkerHost } = await import('./utility-worker-host')
  const host = new UtilityWorkerHost(
    'Orca chat reader',
    () => 'host.js',
    () => {
      throw new Error('unexpected in-process fallback')
    },
    undefined,
    undefined,
    1024
  )
  return () => host.spawn({ filename: 'reader.js', name: 'orca-journal-sql-reader' })
}

it('keeps active readers on one reply budget after a sibling fails to start', async () => {
  const spawn = await readerHost()
  const a = spawn()
  const original = electronMock.children[0]!
  original.emit('message', { type: 'ready' })
  const releases: (() => void)[] = []
  const receive = (message: string, release: () => void) => {
    if (message === 'ready') {
      release()
    } else {
      releases.push(release)
    }
  }
  a.on('message', receive)
  const reply = Buffer.from(JSON.stringify('x'.repeat(776)))
  original.budget.offer(1, Buffer.from('"ready"'))
  original.budget.offer(1, reply)
  const b = spawn()
  b.once('error', (error) => expect(error).toMatchObject({ code: 'ERR_WORKER_INIT_FAILED' }))
  original.readers.get(2)!.postMessage(initFailure)
  const c = spawn()
  c.on('message', receive)
  electronMock.children[1]?.emit('message', { type: 'ready' })
  const current = electronMock.children.at(-1)!
  current.budget.offer(3, Buffer.from('"ready"'))
  current.budget.offer(3, reply)
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(a.unreleasedBytes! + c.unreleasedBytes!).toBe(778)
  releases[0]!()
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(c.unreleasedBytes).toBe(778)
  releases[1]!()
  original.readers.get(1)!.postMessage({ type: 'exit', code: 0 })
  current.readers.get(3)!.postMessage({ type: 'exit', code: 0 })
  expect(original.killed).toBe(true)
})

it('replaces a host with a terminating reader and drains it even if exit never arrives', async () => {
  const spawn = await readerHost()
  vi.useFakeTimers()
  try {
    const sibling = spawn()
    const original = electronMock.children[0]!
    original.emit('message', { type: 'ready' })
    const failed = spawn()
    failed.once('error', (error) => expect(error).toMatchObject({ code: 'ERR_WORKER_INIT_FAILED' }))
    original.readers.get(2)!.postMessage(initFailure)
    const stopped = sibling.terminate()
    const next = spawn()
    const fresh = electronMock.children[1]!
    fresh.emit('message', { type: 'ready' })
    const received = Promise.withResolvers<string>()
    next.on('message', (message, release) => {
      release()
      received.resolve(message)
    })
    fresh.budget.offer(3, Buffer.from('"ready"'))
    await expect(received.promise).resolves.toBe('ready')
    expect(original.killed).toBe(false)
    await vi.runAllTimersAsync()
    expect(original.killed).toBe(true)
    await expect(stopped).resolves.toBe(1)
    expect(fresh.killed).toBe(false)
    const done = next.terminate()
    fresh.readers.get(3)!.postMessage({ type: 'exit', code: 0 })
    await expect(done).resolves.toBe(0)
    await vi.runAllTimersAsync()
  } finally {
    vi.useRealTimers()
  }
})

it('opens the next journal read after two failed starts without siblings', async () => {
  const spawn = await readerHost()
  const { JournalSqlReaderPool } =
    await import('../native-chat/agent-session-journal/journal-sql-reader-pool')
  const { setJournalSqlReaderSpawner } =
    await import('../native-chat/agent-session-journal/sql-reader/journal-sql-reader-spawn')
  setJournalSqlReaderSpawner(spawn)
  const pool = new JournalSqlReaderPool('a.db', 'a.db', 'reader.js')
  vi.useFakeTimers()
  try {
    for (const index of [0, 1]) {
      const first = pool.importState('a')
      const original = electronMock.children[index]!
      original.emit('message', { type: 'ready' })
      original.readers.get(index + 1)!.postMessage(initFailure)
      await expect(first).rejects.toMatchObject({ code: 'ERR_WORKER_INIT_FAILED' })
      expect(original.killed).toBe(true)
    }

    // Only a fresh process can start another thread.
    const retry = pool.importState('b').catch((error: unknown) => error)
    const fresh = electronMock.children[2]
    fresh?.emit('message', { type: 'ready' })
    const reader = fresh?.readers.get(3)
    reader?.on(
      'message',
      ({ data }: { data: { type: 'terminate' } | { type: 'post'; message: { id: number } } }) => {
        if (data.type === 'terminate') {
          reader.postMessage({ type: 'exit', code: 0 })
        } else {
          reader.postMessage({
            type: 'json-message',
            more: false,
            json: JSON.stringify({
              type: 'import-state',
              id: data.message.id,
              state: { state: 'ready', epoch: 'b' }
            })
          })
        }
      }
    )
    reader?.postMessage({ type: 'json-message', more: false, json: '{"type":"ready"}' })
    await vi.advanceTimersByTimeAsync(10000)
    expect(await retry).toEqual({ state: 'ready', epoch: 'b' })
    await pool.close()
    await vi.runAllTimersAsync()
    expect(fresh?.killed).toBe(true)
  } finally {
    vi.useRealTimers()
  }
})
