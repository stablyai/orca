import { describe, expect, it, vi } from 'vitest'
import {
  drainGpuPreferenceRegistrySync,
  GPU_REGISTRY_SYNC_DRAIN_MS,
  enqueueGpuPreferenceRegistrySync,
  waitForGpuPreferenceRegistrySync
} from './windows-gpu-preference-sync-queue'

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => undefined
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe('windows gpu preference sync queue', () => {
  it('runs syncs in order and drains only when every queued sync has finished', async () => {
    const order: string[] = []
    const first = deferred()
    void enqueueGpuPreferenceRegistrySync(async () => {
      await first.promise
      order.push('first')
    })
    void enqueueGpuPreferenceRegistrySync(async () => {
      order.push('second')
    })
    const drained = waitForGpuPreferenceRegistrySync(5_000).then(() => order.push('drained'))
    first.resolve()
    await drained
    expect(order).toEqual(['first', 'second', 'drained'])
  })

  it('keeps going after a failed sync', async () => {
    void enqueueGpuPreferenceRegistrySync(() => Promise.reject(new Error('reg.exe failed')))
    let ran = false
    await enqueueGpuPreferenceRegistrySync(async () => {
      ran = true
    })
    expect(ran).toBe(true)
  })

  it('drain used by relaunch paths waits for a pending registry write', async () => {
    const pending = deferred()
    let written = false
    void enqueueGpuPreferenceRegistrySync(async () => {
      await pending.promise
      written = true
    })
    const drained = drainGpuPreferenceRegistrySync()
    pending.resolve()
    await drained
    expect(written).toBe(true)
  })

  it('shares one deadline between every drain of the same hung sync', async () => {
    vi.useFakeTimers()
    const hung = deferred()
    try {
      void enqueueGpuPreferenceRegistrySync(() => hung.promise)
      let drains = 0
      const relaunch = (async () => {
        for (; drains < 4; drains += 1) {
          await drainGpuPreferenceRegistrySync()
        }
      })()
      await vi.advanceTimersByTimeAsync(GPU_REGISTRY_SYNC_DRAIN_MS - 1)
      expect(drains).toBe(0)
      await vi.advanceTimersByTimeAsync(10)
      expect(drains).toBe(4)
      await relaunch
    } finally {
      vi.useRealTimers()
      hung.resolve()
      await waitForGpuPreferenceRegistrySync(5_000)
    }
  })

  it('stops waiting for a hung sync after the timeout', async () => {
    const hung = deferred()
    void enqueueGpuPreferenceRegistrySync(() => hung.promise)
    const started = Date.now()
    await waitForGpuPreferenceRegistrySync(20)
    expect(Date.now() - started).toBeLessThan(2_000)
    hung.resolve()
    await waitForGpuPreferenceRegistrySync(5_000)
  })
})
