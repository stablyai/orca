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
import { JournalMaintenanceIdleGate } from '../maintenance/journal-sql-maintenance-idle-gate'

afterEach(() => {
  spawnedWorkers.length = 0
  spawnedWorkerData.length = 0
  vi.useRealTimers()
})

describe('JournalSqlOwner idle-stop', () => {
  it('idle-stops after TTL and transparently respawns with deferred indexes on next request', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const owner = new JournalSqlOwner('/tmp/test.sqlite', '/tmp', '/tmp/worker.js', {
      idleStopMs: 5_000
    })
    const onFault = vi.fn()
    owner.onFault = onFault

    expect(spawnedWorkers).toHaveLength(1)
    expect(spawnedWorkerData[0]).toMatchObject({ initialized: false })
    const first = spawnedWorkers[0]!
    first.emitReady(false)
    await expect(owner.opened()).resolves.toBe(false)
    owner.startDeferredIndexes()
    expect(first.posted.some((m) => m.command.type === 'start-deferred-indexes')).toBe(true)

    await vi.advanceTimersByTimeAsync(5_000)
    expect(owner.isWorkerActive).toBe(false)
    expect(onFault).not.toHaveBeenCalled()

    const req = owner.maintain({ kind: 'compaction-state' })
    await Promise.resolve()
    expect(spawnedWorkers).toHaveLength(2)
    expect(spawnedWorkerData[1]).toMatchObject({ initialized: true })
    const second = spawnedWorkers[1]!
    second.emitReady(false)
    await Promise.resolve()
    await Promise.resolve()

    expect(second.posted.some((m) => m.command.type === 'start-deferred-indexes')).toBe(true)
    const maintMsg = second.posted.find((m) => m.command.type === 'maintenance')
    expect(maintMsg).toBeDefined()
    second.emitResponse({
      type: 'maintenance',
      id: maintMsg!.id,
      result: { kind: 'compaction-state', completedAt: 123 }
    })
    await expect(req).resolves.toEqual({ kind: 'compaction-state', completedAt: 123 })
    await owner.close()
  })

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

  it('closes cleanly while already idle-stopped without spawning a new worker', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const owner = new JournalSqlOwner('/tmp/test.sqlite', '/tmp', '/tmp/worker.js', {
      idleStopMs: 1_000
    })
    spawnedWorkers[0]!.emitReady(false)
    await owner.opened()

    await vi.advanceTimersByTimeAsync(1_000)
    expect(owner.isWorkerActive).toBe(false)
    expect(spawnedWorkers).toHaveLength(1)

    await owner.close()
    expect(spawnedWorkers).toHaveLength(1)
  })

  it('still surfaces JournalIndeterminateWriteError and onFault on unexpected worker exit', async () => {
    const owner = new JournalSqlOwner('/tmp/test.sqlite', '/tmp', '/tmp/worker.js', {
      idleStopMs: 60_000
    })
    const onFault = vi.fn()
    owner.onFault = onFault
    const worker = spawnedWorkers[0]!
    worker.emitReady(false)
    await owner.opened()

    const pending = owner.maintain({ kind: 'page-reclaim' })
    await Promise.resolve()
    worker.emit('exit', 1)

    await expect(pending).rejects.toBeInstanceOf(JournalIndeterminateWriteError)
    expect(onFault).toHaveBeenCalledTimes(1)
    await owner.close()
  })

  it('posts synchronously on warm path so a request followed synchronously by close precedes close', async () => {
    const owner = new JournalSqlOwner('/tmp/test.sqlite', '/tmp', '/tmp/worker.js', {
      idleStopMs: 60_000
    })
    const onFault = vi.fn()
    owner.onFault = onFault
    const worker = spawnedWorkers[0]!
    worker.autoRespondClose = false
    worker.emitReady(false)
    await owner.opened()

    const pending = owner.maintain({ kind: 'compaction-state' })
    const closing = owner.close()

    expect(worker.posted.map((m) => m.command.type)).toEqual(['maintenance', 'close'])
    const [maintMsg, closeMsg] = worker.posted
    worker.emitResponse({
      type: 'maintenance',
      id: maintMsg!.id,
      result: { kind: 'compaction-state', completedAt: 789 }
    })
    worker.emitResponse({ type: 'done', id: closeMsg!.id })
    worker.emit('exit', 0)

    await expect(pending).resolves.toEqual({ kind: 'compaction-state', completedAt: 789 })
    await expect(closing).resolves.toBeUndefined()
    expect(onFault).not.toHaveBeenCalled()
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
    expect(onFault).toHaveBeenCalledTimes(1)
    await owner.close()
  })
})

describe('JournalMaintenanceIdleGate', () => {
  it('skips redundant compaction, reclaim, and sweep when mutationGeneration is unchanged', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(10_000_000)
    const gate = new JournalMaintenanceIdleGate(6 * 60 * 60_000)
    const maintain = vi.fn(async () => ({
      kind: 'compaction-state' as const,
      completedAt: 9_999_000
    }))

    gate.syncMutationGeneration(0)
    await gate.runCompactionIfDue(
      { maintain },
      async () => false,
      () => false
    )
    gate.recordReclaim(false)
    gate.recordSweep(false)
    expect(maintain).toHaveBeenCalledTimes(1)

    // Next minute with no mutations: everything is skipped
    vi.setSystemTime(10_060_000)
    gate.syncMutationGeneration(0)
    expect(gate.needsReclaim).toBe(false)
    expect(gate.needsSweep).toBe(false)
    await gate.runCompactionIfDue(
      { maintain },
      async () => false,
      () => false
    )
    expect(maintain).toHaveBeenCalledTimes(1)

    // Mutation bumps generation -> reclaim & sweep re-armed
    gate.syncMutationGeneration(1)
    expect(gate.needsReclaim).toBe(true)
    expect(gate.needsSweep).toBe(true)

    // After compaction interval elapses -> compaction-state + compaction-complete run
    vi.setSystemTime(9_999_000 + 6 * 60 * 60_000)
    await gate.runCompactionIfDue(
      { maintain },
      async () => false,
      () => false
    )
    expect(maintain).toHaveBeenCalledTimes(3)
    expect(maintain).toHaveBeenNthCalledWith(2, { kind: 'compaction-state' })
    expect(maintain).toHaveBeenNthCalledWith(3, {
      kind: 'compaction-complete',
      now: 9_999_000 + 6 * 60 * 60_000
    })
  })
})
