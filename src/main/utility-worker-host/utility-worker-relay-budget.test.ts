import { serialize } from 'node:v8'
import { installBackendHeavyWorkerHost } from '../host/backend-heavy-worker-host'
import { spawnHeavyWorker } from './heavy-worker-spawn'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  UTILITY_WORKER_RELAY_HOLD_LIMIT_MS,
  UtilityWorkerRelayBudget
} from './utility-worker-relay-budget'
import type { UtilityWorkerHostRequest } from './utility-worker-host-protocol'
import { UtilityWorkerHost } from './utility-worker-host'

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
    posted: UtilityWorkerHostRequest[] = []
    killed = false
    stderr = new EventEmitter()
    postMessage(message: UtilityWorkerHostRequest): void {
      this.posted.push(message)
    }
    kill(): boolean {
      this.killed = true
      return true
    }
  }
  const children: FakeUtilityChild[] = []
  const portPairs: { port1: FakePort; port2: FakePort }[] = []
  return {
    FakePort,
    FakeUtilityChild,
    children,
    portPairs,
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
      electronMock.portPairs.push({ port1: this.port1, port2: this.port2 })
    }
  }
}))

afterEach(() => {
  electronMock.children.length = 0
  electronMock.portPairs.length = 0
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

it('keeps a completed transcript when the port and its deadline are both waiting', () => {
  vi.useFakeTimers()
  try {
    const accept = installBackendHeavyWorkerHost({ call: async () => null })
    const worker = spawnHeavyWorker('fork.js', { name: 'orca-claude-rewind-transcript' })
    const events: unknown[] = []
    worker.on('message', (reply) => events.push(reply))
    worker.on('error', () => events.push('failed'))
    worker.on('exit', (code) => events.push(code))
    const port = new electronMock.FakePort()
    vi.advanceTimersToNextTimer()
    accept(1, port)
    port.emit('message', { data: { type: 'message', bytes: serialize('copied'), more: false } })
    port.emit('message', { data: { type: 'exit', code: 0 } })
    vi.runAllTimers()
    expect(events).toEqual(['copied', 0])
  } finally {
    vi.useRealTimers()
  }
})

describe('UtilityWorkerHost replacement', () => {
  it('moves new workers off a host whose threads stopped starting, and lets its healthy worker finish', async () => {
    vi.useFakeTimers()
    try {
      const { children, portPairs } = electronMock
      const host = new UtilityWorkerHost(
        'test host',
        () => 'entry.js',
        () => {
          throw new Error('unexpected in-process worker')
        }
      )
      const spawn = () => host.spawn({ filename: 'reader.js', name: 'orca-journal-sql-reader' })
      const answer = (worker: number, data: unknown) => portPairs[worker]!.port1.postMessage(data)

      const healthy = spawn()
      children[0]!.emit('message', { type: 'ready' })
      answer(0, { type: 'loaded' })
      const replies: unknown[] = []
      healthy.on('message', (message) => replies.push(message))

      const remote = host.spawnRemote(
        { filename: 'scan.js', name: 'orca-workspace-space-scan' },
        () => {},
        () => {
          throw new Error('interrupted a healthy scan')
        }
      )
      const failures: unknown[] = []
      spawn().on('error', (error) => failures.push(error))
      answer(2, {
        type: 'error',
        error: { name: 'Error', message: 'EINVAL', code: 'ERR_WORKER_INIT_FAILED' }
      })
      expect(failures).toHaveLength(1)

      // The replacement never answers this worker, not even its terminate.
      const silent = spawn()
      expect(children).toHaveLength(2)
      children[1]!.emit('message', { type: 'ready' })
      vi.advanceTimersByTime(10_000)
      const silentExit = silent.terminate()
      spawn()
      expect(children).toHaveLength(3)
      children[2]!.emit('message', { type: 'ready' })
      vi.advanceTimersByTime(2_000)
      expect(children[1]!.killed).toBe(true)
      await silentExit

      answer(0, { type: 'json-message', json: '"still here"', more: false })
      expect(replies).toEqual(['still here'])
      expect(children[0]!.killed).toBe(false)
      const healthyExit = healthy.terminate()
      vi.advanceTimersByTime(2_000)
      expect(children[0]!.killed).toBe(false)
      remote('exit')
      vi.advanceTimersByTime(2_000)
      expect(children[0]!.killed).toBe(true)
      await healthyExit
    } finally {
      vi.useRealTimers()
    }
  })
})
