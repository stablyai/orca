import { serialize } from 'node:v8'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { stringifyStructuredJson } from '../../shared/runtime/structured-json-codec'
import {
  UTILITY_WORKER_RELAY_HOLD_LIMIT_MS,
  UtilityWorkerRelayBudget
} from './utility-worker-relay-budget'
import type {
  UtilityWorkerHostRequest,
  UtilityWorkerPortEvent
} from './utility-worker-host-protocol'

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

import { UtilityWorkerHost } from './utility-worker-host'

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

  it('keeps saturated per-worker admission linear across Q and 10Q and drains every reply in exact FIFO order', () => {
    const measureDistinctBlockedWorkers = (workerCount: number) => {
      let byteLengthReads = 0
      class TrackedBytes extends Uint8Array {
        override get byteLength(): number {
          byteLengthReads += 1
          return super.byteLength
        }
      }
      const budget = new UtilityWorkerRelayBudget(
        () => {},
        () => {}
      )
      for (let id = 1; id <= workerCount; id += 1) {
        budget.setWorkerLimit(id, 128)
        budget.offer(id, new Uint8Array(128))
      }
      byteLengthReads = 0
      for (let id = 1; id <= workerCount; id += 1) {
        budget.offer(id, new TrackedBytes(64))
      }
      return byteLengthReads
    }

    // Per-worker queues check only the offered worker's head once (O(1)/offer vs O(Q^2) shared scan).
    expect(measureDistinctBlockedWorkers(50)).toBe(50)
    expect(measureDistinctBlockedWorkers(500)).toBe(500)

    const verifySameWorkerFifo = (count: number) => {
      const relayed: { id: number; tag: number; seq: number | undefined }[] = []
      const budget = new UtilityWorkerRelayBudget(
        (id, bytes, seq) => relayed.push({ id, tag: bytes[0] ?? 0, seq }),
        () => {}
      )
      budget.setWorkerLimit(1, 128)
      budget.setWorkerLimit(3, 128)

      // Fill worker 1's 128 B credit so subsequent same-worker offers stay blocked.
      budget.offer(1, new Uint8Array(128))
      const expectedTags: number[] = []
      for (let i = 1; i <= count; i += 1) {
        const tag = i % 251
        expectedTags.push(tag)
        const payload = new Uint8Array(64)
        payload[0] = tag
        budget.offer(1, payload)
      }

      // Sibling worker 3 and unbudgeted worker 2 still make immediate progress.
      budget.offer(2, new Uint8Array([99]))
      budget.offer(3, new Uint8Array([77]))
      expect(relayed[1]).toEqual({ id: 2, tag: 99, seq: undefined })
      expect(relayed[2]).toEqual({ id: 3, tag: 77, seq: 2 })

      // Partially drain all but the final blocked reply, then ack to finish draining in exact FIFO order.
      const drainedTags: number[] = []
      let cursor = 0
      while (cursor < relayed.length) {
        const item = relayed[cursor++]!
        if (item.id === 1 && item.seq !== undefined) {
          if (cursor > 1) {
            drainedTags.push(item.tag)
          }
          budget.ack(item.seq)
        }
      }
      expect(drainedTags).toEqual(expectedTags)
    }

    verifySameWorkerFifo(50)
    verifySameWorkerFifo(500)
  })
})

describe('UtilityWorkerHost batched acks', () => {
  it('coalesces acks per setImmediate and flushes before worker exit or host retire', async () => {
    const host = new UtilityWorkerHost(
      'test-readers',
      () => '/tmp/host-entry.js',
      () => {
        throw new Error('should not fall back in-process')
      },
      undefined,
      undefined,
      1024
    )

    const worker = host.spawn({ filename: '/tmp/reader.js', name: 'orca-journal-sql-reader' })
    const child = electronMock.children[0]!
    const { port1 } = electronMock.portPairs[0]!

    child.emit('message', { type: 'ready' })
    const releases: (() => void)[] = []
    worker.on('message', (_message: unknown, release?: () => void) => {
      if (release) {
        releases.push(release)
      }
    })

    const sendReply = (seq: number) => {
      const event: UtilityWorkerPortEvent = {
        type: 'message',
        bytes: serialize({ ok: seq }),
        more: false,
        seq
      }
      port1.postMessage(event)
    }

    sendReply(1)
    sendReply(2)
    sendReply(3)
    for (const release of releases.splice(0)) {
      release()
    }

    // Not flushed synchronously; coalesced into a single { type: 'ack', seqs } on setImmediate.
    const acksBefore = child.posted.filter((msg) => msg.type === 'ack')
    expect(acksBefore).toEqual([])

    await new Promise<void>((resolve) => setImmediate(resolve))
    const acksAfter = child.posted.filter((msg) => msg.type === 'ack')
    expect(acksAfter).toEqual([{ type: 'ack', seqs: [1, 2, 3] }])

    // Pending acks flush synchronously before worker exit.
    sendReply(4)
    sendReply(5)
    for (const release of releases.splice(0)) {
      release()
    }
    const exitEvent: UtilityWorkerPortEvent = { type: 'exit', code: 0 }
    port1.postMessage(exitEvent)
    const acksOnExit = child.posted.filter((msg) => msg.type === 'ack')
    expect(acksOnExit).toEqual([
      { type: 'ack', seqs: [1, 2, 3] },
      { type: 'ack', seqs: [4, 5] }
    ])

    // Also flush on host retire / will-quit if a second worker leaves pending acks.
    const worker2 = host.spawn({ filename: '/tmp/reader.js', name: 'orca-journal-sql-reader' })
    const { port1: port1b } = electronMock.portPairs[1]!
    const releases2: (() => void)[] = []
    worker2.on('message', (_message: unknown, release?: () => void) => {
      if (release) {
        releases2.push(release)
      }
    })
    port1b.postMessage({
      type: 'message',
      bytes: serialize({ ok: 6 }),
      more: false,
      seq: 6
    } satisfies UtilityWorkerPortEvent)
    releases2.pop()?.()
    electronMock.appEmitter.emit('will-quit')
    expect(child.posted.filter((msg) => msg.type === 'ack')).toEqual([
      { type: 'ack', seqs: [1, 2, 3] },
      { type: 'ack', seqs: [4, 5] },
      { type: 'ack', seqs: [6] }
    ])
    const terminated = worker2.terminate()
    port1b.postMessage({ type: 'exit', code: 0 } satisfies UtilityWorkerPortEvent)
    await terminated
  })

  it('forwards per-spawn relayBudgetBytes on an unbudgeted host without setting a host-wide limit', async () => {
    const host = new UtilityWorkerHost(
      'test-heavy',
      () => '/tmp/host-entry.js',
      () => {
        throw new Error('should not fall back in-process')
      }
    )

    const catalog = host.spawn({
      filename: '/tmp/worktree-catalog-worker-entry.js',
      name: 'orca-worktree-catalog',
      relayBudgetBytes: 32 * 2 ** 20
    })
    const scan = host.spawn({
      filename: '/tmp/workspace-space-scan-worker-entry.js',
      name: 'orca-workspace-space-scan'
    })
    const child = electronMock.children[0]!
    const { port1: catalogPort } = electronMock.portPairs[0]!
    const { port1: scanPort } = electronMock.portPairs[1]!

    child.emit('message', { type: 'ready' })
    expect(child.posted.filter((msg) => msg.type === 'budget')).toEqual([])
    const spawns = child.posted.filter((msg) => msg.type === 'spawn')
    expect(spawns).toHaveLength(2)
    expect(spawns[0]).toMatchObject({
      name: 'orca-worktree-catalog',
      relayBudgetBytes: 32 * 2 ** 20
    })
    expect(spawns[1]).toMatchObject({ name: 'orca-workspace-space-scan' })
    expect(spawns[1]?.relayBudgetBytes).toBeUndefined()

    const catalogReleases: (() => void)[] = []
    catalog.on('message', (_msg: unknown, release?: () => void) => {
      if (release) {
        catalogReleases.push(release)
      }
    })
    const scanReleases: ((() => void) | undefined)[] = []
    scan.on('message', (_msg: unknown, release?: () => void) => {
      scanReleases.push(release)
    })

    catalogPort.postMessage({
      type: 'message',
      bytes: serialize({ ok: 'catalog' }),
      more: false,
      seq: 1
    } satisfies UtilityWorkerPortEvent)
    scanPort.postMessage({
      type: 'message',
      bytes: serialize({ ok: 'scan' }),
      more: false
    } satisfies UtilityWorkerPortEvent)

    expect(catalogReleases).toHaveLength(1)
    expect(scanReleases).toEqual([undefined])
    catalogReleases[0]!()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(child.posted.filter((msg) => msg.type === 'ack')).toEqual([{ type: 'ack', seqs: [1] }])

    const doneCatalog = catalog.terminate()
    const doneScan = scan.terminate()
    catalogPort.postMessage({ type: 'exit', code: 0 } satisfies UtilityWorkerPortEvent)
    scanPort.postMessage({ type: 'exit', code: 0 } satisfies UtilityWorkerPortEvent)
    await Promise.all([doneCatalog, doneScan])
  })

  it('preserves Map and Set across chunked json-message replies from the Bun AOT utility host', async () => {
    const host = new UtilityWorkerHost(
      'Orca Journal Host',
      () => '/tmp/utility-worker-host-entry.js',
      () => {
        throw new Error('should not fall back in-process')
      }
    )
    const worker = host.spawn({
      filename: '/tmp/journal-sql-reader-entry.js',
      name: 'orca-journal-sql-reader'
    })
    const child = electronMock.children[0]!
    const { port1 } = electronMock.portPairs[0]!
    child.emit('message', { type: 'ready' })

    const received: unknown[] = []
    worker.on('message', (msg: unknown) => received.push(msg))

    const payload = {
      id: 7,
      ok: true,
      result: {
        workingHelpers: new Map<string, string | null>([
          ['sub-1', null],
          ['sub-2', 'sub-1']
        ]),
        settledHelpers: new Set(['sub-done']),
        nativePromptKeys: new Set(['turn-1'])
      }
    }
    const encoded = stringifyStructuredJson(payload)
    const mid = Math.floor(encoded.length / 2)
    port1.postMessage({
      type: 'json-message',
      json: encoded.slice(0, mid),
      more: true,
      seq: 1
    } satisfies UtilityWorkerPortEvent)
    port1.postMessage({
      type: 'json-message',
      json: encoded.slice(mid),
      more: false,
      seq: 1
    } satisfies UtilityWorkerPortEvent)

    expect(received).toHaveLength(1)
    const reply = received[0]
    if (
      typeof reply !== 'object' ||
      reply === null ||
      !('result' in reply) ||
      typeof reply.result !== 'object' ||
      reply.result === null
    ) {
      throw new Error('Expected structured reply object')
    }
    const view = Object.fromEntries(Object.entries(reply.result))
    expect(view.workingHelpers).toBeInstanceOf(Map)
    expect(view.settledHelpers).toBeInstanceOf(Set)
    expect(view.nativePromptKeys).toBeInstanceOf(Set)
    if (view.workingHelpers instanceof Map) {
      expect([...view.workingHelpers.keys()]).toEqual(['sub-1', 'sub-2'])
      expect(view.workingHelpers.get('sub-2')).toBe('sub-1')
    }
    if (view.settledHelpers instanceof Set) {
      expect([...view.settledHelpers]).toEqual(['sub-done'])
    }
    if (view.nativePromptKeys instanceof Set) {
      expect([...view.nativePromptKeys]).toEqual(['turn-1'])
    }

    const done = worker.terminate()
    port1.postMessage({ type: 'exit', code: 0 } satisfies UtilityWorkerPortEvent)
    await done
  })
})
