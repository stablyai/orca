import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBackendWindowReadyWaiters } from './backend-window-ready-waiters'

function createHarness() {
  let disposed = false
  const live = new Set(['w1', 'w2'])
  const ready = new Set<string>()
  const listeners = new Set<(key: string) => void>()
  const waiters = createBackendWindowReadyWaiters({
    isDisposed: () => disposed,
    isLive: (key) => live.has(key),
    hasLayoutSubscription: (key) => ready.has(key),
    onLayoutSubscriptionReady: (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    }
  })
  return {
    waiters,
    ready,
    listeners,
    dispose: () => {
      disposed = true
      waiters.cancelAll()
    },
    emitReady: (key: string) => {
      ready.add(key)
      listeners.forEach((fn) => fn(key))
    }
  }
}

describe('createBackendWindowReadyWaiters', () => {
  afterEach(() => vi.useRealTimers())

  it('resolves immediately when ready, not live, or disposed', async () => {
    const h = createHarness()
    h.ready.add('w1')
    await expect(h.waiters.waitUntilReady('w1', 100)).resolves.toBe(true)
    await expect(h.waiters.waitUntilReady('missing', 100)).resolves.toBe(false)
    h.dispose()
    await expect(h.waiters.waitUntilReady('w1', 100)).resolves.toBe(false)
    expect(h.listeners.size).toBe(0)
  })

  it('resolves true on layout-subscription ready and false on timeout, cancel, or dispose', async () => {
    vi.useFakeTimers()
    const h = createHarness()

    const waiting = h.waiters.waitUntilReady('w1', 100)
    h.emitReady('w2')
    expect(h.listeners.size).toBe(1)
    h.emitReady('w1')
    await expect(waiting).resolves.toBe(true)
    expect(h.listeners.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)

    h.ready.clear()
    const timedOut = h.waiters.waitUntilReady('w1', 50)
    await vi.advanceTimersByTimeAsync(50)
    await expect(timedOut).resolves.toBe(false)

    const cancelled = h.waiters.waitUntilReady('w1', 500)
    const remaining = h.waiters.waitUntilReady('w2', 500)
    h.waiters.cancelWaiters('w1')
    await expect(cancelled).resolves.toBe(false)
    expect(h.listeners.size).toBe(1)
    expect(vi.getTimerCount()).toBe(1)

    h.dispose()
    await expect(remaining).resolves.toBe(false)
    expect(h.listeners.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })
})
