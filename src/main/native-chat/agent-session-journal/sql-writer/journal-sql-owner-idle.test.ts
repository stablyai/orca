import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { JournalSqlRequest, JournalSqlResponse } from './journal-sql-protocol'

type PostedMessage = { id: number; command: JournalSqlRequest['command'] }

class FakeWorker extends EventEmitter {
  readonly posted: PostedMessage[] = []
  terminated = false
  autoRespondClose = true

  postMessage(message: PostedMessage): void {
    this.posted.push(message)
    if (message.command.type === 'close' && this.autoRespondClose) {
      queueMicrotask(() => {
        this.emit('message', { type: 'done', id: message.id } satisfies JournalSqlResponse)
        this.emit('exit', 0)
      })
    }
  }

  terminate(): Promise<number> {
    this.terminated = true
    queueMicrotask(() => this.emit('exit', 0))
    return Promise.resolve(0)
  }

  emitReady(readOnly = false): void {
    this.emit('message', { type: 'ready', readOnly } satisfies JournalSqlResponse)
  }

  emitResponse(response: JournalSqlResponse): void {
    this.emit('message', response)
  }
}

const spawnedWorkers: FakeWorker[] = []
const spawnedWorkerData: unknown[] = []

vi.mock('../../../worker-threads/worker-thread-spawn', () => ({
  spawnWorkerThread: vi.fn((_path: string, options?: { workerData?: unknown }) => {
    const worker = new FakeWorker()
    spawnedWorkers.push(worker)
    spawnedWorkerData.push(options?.workerData)
    return worker
  })
}))

import { JournalIndeterminateWriteError, JournalSqlOwner } from '../journal-sql-owner'

afterEach(() => {
  spawnedWorkers.length = 0
  spawnedWorkerData.length = 0
  vi.useRealTimers()
})

describe('JournalSqlOwner idle-stop', () => {
  it('serializes a request arriving while idle-stop is in flight without losing the request', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const owner = new JournalSqlOwner('/tmp/test.sqlite', '/tmp', '/tmp/worker.js', {
      idleStopMs: 1_000
    })
    const first = spawnedWorkers[0]!
    first.autoRespondClose = false
    first.emitReady(false)
    await owner.opened()

    vi.advanceTimersByTime(1_000)
    const closeMsg = first.posted.find((m) => m.command.type === 'close')
    expect(closeMsg).toBeDefined()

    // Request arrives while first worker is still closing for idle-stop.
    const pending = owner.maintain({ kind: 'compaction-state' })
    await Promise.resolve()
    expect(spawnedWorkers).toHaveLength(1)

    // Finish closing the first worker; owner must now spawn the second worker and dispatch.
    first.emitResponse({ type: 'done', id: closeMsg!.id })
    first.emit('exit', 0)
    await vi.waitFor(() => {
      expect(spawnedWorkers).toHaveLength(2)
    })
    const second = spawnedWorkers[1]!
    second.emitReady(false)
    await vi.waitFor(() => {
      expect(second.posted.some((m) => m.command.type === 'maintenance')).toBe(true)
    })

    const maintMsg = second.posted.find((m) => m.command.type === 'maintenance')
    expect(maintMsg).toBeDefined()
    second.emitResponse({
      type: 'maintenance',
      id: maintMsg!.id,
      result: { kind: 'compaction-state', completedAt: 456 }
    })
    await expect(pending).resolves.toEqual({ kind: 'compaction-state', completedAt: 456 })
    await owner.close()
  })

  it('prevents idle-stop while a fork source hold or legacy custody pass is active', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const owner = new JournalSqlOwner('/tmp/test.sqlite', '/tmp', '/tmp/worker.js', {
      idleStopMs: 1_000
    })
    const worker = spawnedWorkers[0]!
    worker.emitReady(false)
    await owner.opened()

    // Acquire fork source hold
    const holdReq = owner.maintain({ kind: 'fork-source-hold', sessionId: 's1' })
    await Promise.resolve()
    const holdMsg = worker.posted.at(-1)!
    worker.emitResponse({
      type: 'maintenance',
      id: holdMsg.id,
      result: { token: 'tok-1' }
    })
    await holdReq

    await vi.advanceTimersByTimeAsync(10_000)
    expect(owner.isWorkerActive).toBe(true)

    // Release fork source hold -> idle-stop can now proceed after TTL
    const releaseReq = owner.maintain({ kind: 'fork-source-release', token: 'tok-1' })
    await Promise.resolve()
    worker.emitResponse({ type: 'maintenance', id: worker.posted.at(-1)!.id, result: null })
    await releaseReq

    // Acquire legacy custody pass -> blocks idle-stop again
    const gateReq = owner.effects([{ kind: 'sweep', operation: { kind: 'legacy-custody-gate' } }])
    await Promise.resolve()
    worker.emitResponse({ type: 'effects', id: worker.posted.at(-1)!.id, results: [true] })
    await gateReq

    await vi.advanceTimersByTimeAsync(10_000)
    expect(owner.isWorkerActive).toBe(true)

    // End legacy custody pass -> idle-stop fires after TTL
    const endReq = owner.effects([
      { kind: 'sweep', operation: { kind: 'legacy-custody-end', unknown: false } }
    ])
    await Promise.resolve()
    worker.emitResponse({ type: 'effects', id: worker.posted.at(-1)!.id, results: [null] })
    await endReq

    await vi.advanceTimersByTimeAsync(1_000)
    expect(owner.isWorkerActive).toBe(false)
    await owner.close()
  })

  it('fails an unanswered write once when the worker exits, then writes with a new worker', async () => {
    const owner = new JournalSqlOwner('/tmp/test.sqlite', '/tmp', '/tmp/worker.js', {
      idleStopMs: 60_000
    })
    const worker = spawnedWorkers[0]!
    worker.emitReady(false)
    await owner.opened()

    const pending = owner.maintain({ kind: 'page-reclaim' })
    await Promise.resolve()
    worker.emit('exit', 1)

    await expect(pending).rejects.toBeInstanceOf(JournalIndeterminateWriteError)
    const next = owner.maintain({ kind: 'compaction-state' })
    await vi.waitFor(() => expect(spawnedWorkers).toHaveLength(2))
    const second = spawnedWorkers[1]!
    second.emitReady(false)
    await vi.waitFor(() => expect(second.posted).toHaveLength(1))
    expect(second.posted[0]!.command.type).toBe('maintenance')
    second.emitResponse({
      type: 'maintenance',
      id: second.posted[0]!.id,
      result: { kind: 'compaction-state', completedAt: 1 }
    })
    await expect(next).resolves.toEqual({ kind: 'compaction-state', completedAt: 1 })
    await owner.close()
  })

  it('rejects awaiting request without hanging if a respawned worker exits before ready', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const owner = new JournalSqlOwner('/tmp/test.sqlite', '/tmp', '/tmp/worker.js', {
      idleStopMs: 1_000
    })
    const onFault = vi.fn()
    owner.onFault = onFault
    spawnedWorkers[0]!.emitReady(false)
    await owner.opened()

    await vi.advanceTimersByTimeAsync(1_000)
    expect(owner.isWorkerActive).toBe(false)

    const pending = owner.maintain({ kind: 'compaction-state' })
    await vi.waitFor(() => {
      expect(spawnedWorkers).toHaveLength(2)
    })
    spawnedWorkers[1]!.emit('exit', 1)

    await expect(pending).rejects.toThrow('journal SQL owner exited (1)')
    expect(onFault).not.toHaveBeenCalled()
    await owner.close()
  })

  it('starts a new worker after a respawned worker fails before ready', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const owner = new JournalSqlOwner('/tmp/test.sqlite', '/tmp', '/tmp/worker.js', {
      idleStopMs: 1_000
    })
    const onFault = vi.fn()
    owner.onFault = onFault
    spawnedWorkers[0]!.emitReady(false)
    await owner.opened()

    await vi.advanceTimersByTimeAsync(1_000)
    expect(owner.isWorkerActive).toBe(false)

    const failed = owner.maintain({ kind: 'compaction-state' })
    await vi.waitFor(() => {
      expect(spawnedWorkers).toHaveLength(2)
    })
    spawnedWorkers[1]!.emit('error', new Error('worker entry missing'))
    await expect(failed).rejects.toThrow('worker entry missing')

    // Next request waits for the failed worker's exit so two writers never run at once.
    const retried = owner.maintain({ kind: 'compaction-state' })
    await Promise.resolve()
    expect(spawnedWorkers).toHaveLength(2)

    spawnedWorkers[1]!.emit('exit', 1)
    await vi.waitFor(() => {
      expect(spawnedWorkers).toHaveLength(3)
    })
    const third = spawnedWorkers[2]!
    third.emitReady(false)
    await vi.waitFor(() => {
      expect(third.posted.some((m) => m.command.type === 'maintenance')).toBe(true)
    })
    third.emitResponse({
      type: 'maintenance',
      id: third.posted.at(-1)!.id,
      result: { kind: 'compaction-state', completedAt: 789 }
    })
    await expect(retried).resolves.toEqual({ kind: 'compaction-state', completedAt: 789 })
    expect(onFault).not.toHaveBeenCalled()
    await owner.close()
  })
})
