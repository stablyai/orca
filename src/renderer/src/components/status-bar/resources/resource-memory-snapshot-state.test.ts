import { describe, expect, it } from 'vitest'
import type { MemorySnapshot } from '../../../../../shared/diagnostics/process-stats-types'
import {
  createMemorySnapshotController,
  type MemorySnapshotUpdate
} from './resource-memory-snapshot-state'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const SAMPLE_SNAPSHOT: MemorySnapshot = {
  app: {
    cpu: 1,
    memory: 100,
    main: { cpu: 1, memory: 100 },
    renderer: { cpu: 0, memory: 0 },
    other: { cpu: 0, memory: 0 },
    history: []
  },
  worktrees: [],
  host: {
    totalMemory: 1024,
    freeMemory: 512,
    availableMemory: 512,
    availableMemorySource: 'free-memory',
    usedMemory: 512,
    memoryUsagePercent: 50,
    cpuCoreCount: 4,
    loadAverage1m: 1
  },
  processMemoryMetric: 'footprint',
  totalCpu: 1,
  totalMemory: 100,
  collectedAt: 1
}

describe('createMemorySnapshotController', () => {
  it('clears stale snapshots and enters unavailable state on null or error results', async () => {
    const updates: MemorySnapshotUpdate[] = []
    let nextResult: () => Promise<MemorySnapshot | null> = async () => SAMPLE_SNAPSHOT
    const controller = createMemorySnapshotController({
      fetchSnapshot: () => nextResult(),
      onUpdate: (update) => updates.push(update)
    })

    expect(controller.getLoadState()).toBe('loading')
    controller.activate()

    await controller.refresh()
    expect(controller.getLoadState()).toBe('ready')
    expect(updates.at(-1)).toEqual({
      snapshot: SAMPLE_SNAPSHOT,
      error: null,
      loadState: 'ready'
    })

    nextResult = async () => null
    await controller.refresh()
    expect(controller.getLoadState()).toBe('unavailable')
    expect(updates.at(-1)).toEqual({
      snapshot: null,
      error: null,
      loadState: 'unavailable'
    })

    nextResult = async () => SAMPLE_SNAPSHOT
    await controller.refresh()
    expect(controller.getLoadState()).toBe('ready')

    nextResult = async () => {
      throw new Error('sweep failed')
    }
    await controller.refresh()
    expect(controller.getLoadState()).toBe('unavailable')
    expect(updates.at(-1)).toEqual({
      snapshot: null,
      error: 'Error: sweep failed',
      loadState: 'unavailable'
    })
  })

  it('transitions to loading on retry, guards against double-clicks, and recovers on success', async () => {
    const updates: MemorySnapshotUpdate[] = []
    const requests: ReturnType<typeof deferred<MemorySnapshot | null>>[] = []
    const controller = createMemorySnapshotController({
      fetchSnapshot: () => {
        const req = deferred<MemorySnapshot | null>()
        requests.push(req)
        return req.promise
      },
      onUpdate: (update) => updates.push(update)
    })

    controller.activate()
    const initial = controller.refresh()
    requests[0].resolve(null)
    await initial
    expect(controller.getLoadState()).toBe('unavailable')
    expect(requests).toHaveLength(1)

    // Two synchronous retry clicks must only trigger one fetch and show loading while pending.
    const firstRetry = controller.retry()
    const duplicateRetry = controller.retry()
    expect(controller.getLoadState()).toBe('loading')
    expect(updates.at(-1)).toEqual({
      snapshot: null,
      error: null,
      loadState: 'loading'
    })
    expect(requests).toHaveLength(2)

    requests[1].resolve(SAMPLE_SNAPSHOT)
    await Promise.all([firstRetry, duplicateRetry])
    expect(controller.getLoadState()).toBe('ready')
    expect(updates.at(-1)).toEqual({
      snapshot: SAMPLE_SNAPSHOT,
      error: null,
      loadState: 'ready'
    })
  })

  it('ignores inactive-view errors and does not flicker to loading on background polls', async () => {
    const updates: MemorySnapshotUpdate[] = []
    let nextResult: () => Promise<MemorySnapshot | null> = async () => null
    const controller = createMemorySnapshotController({
      fetchSnapshot: () => nextResult(),
      onUpdate: (update) => updates.push(update)
    })

    controller.activate()
    await controller.refresh()
    expect(controller.getLoadState()).toBe('unavailable')

    const pendingPoll = deferred<MemorySnapshot | null>()
    nextResult = () => pendingPoll.promise
    const pollPromise = controller.refresh()
    expect(controller.getLoadState()).toBe('unavailable')

    pendingPoll.reject(new Error('view_not_visible'))
    await pollPromise
    expect(controller.getLoadState()).toBe('unavailable')
    expect(updates).toHaveLength(1)
  })

  it('resets unavailable state to loading when reactivated until the fresh poll settles', async () => {
    const updates: MemorySnapshotUpdate[] = []
    const requests: ReturnType<typeof deferred<MemorySnapshot | null>>[] = []
    const controller = createMemorySnapshotController({
      fetchSnapshot: () => {
        const req = deferred<MemorySnapshot | null>()
        requests.push(req)
        return req.promise
      },
      onUpdate: (update) => updates.push(update)
    })

    controller.activate()
    const first = controller.refresh()
    requests[0].resolve(null)
    await first
    expect(controller.getLoadState()).toBe('unavailable')

    controller.deactivate()
    controller.activate()
    expect(controller.getLoadState()).toBe('loading')
    expect(updates.at(-1)).toEqual({
      snapshot: null,
      error: null,
      loadState: 'loading'
    })

    const reopened = controller.refresh()
    expect(controller.getLoadState()).toBe('loading')
    requests[1].resolve(SAMPLE_SNAPSHOT)
    await reopened
    expect(controller.getLoadState()).toBe('ready')
  })
})
