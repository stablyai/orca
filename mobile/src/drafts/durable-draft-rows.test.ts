// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  durableDraftRow,
  releaseDurableDraftRow,
  resetDurableDraftRowsForTests,
  type DurableDraftRowBackend
} from './durable-draft-rows'

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state })
  document.dispatchEvent(new Event('visibilitychange'))
}

function createMemoryBackend(initial: unknown = null) {
  let stored = initial
  let failRemaining = 0
  let alwaysFail = false
  const writes: unknown[] = []
  const backend: DurableDraftRowBackend = {
    read: async () => ({ ok: true, value: stored }),
    write: async (value) => {
      writes.push(value)
      if (alwaysFail || failRemaining > 0) {
        if (failRemaining > 0) {
          failRemaining -= 1
        }
        return false
      }
      stored = value
      return true
    }
  }
  return {
    backend,
    writes,
    getStored: () => stored,
    failNext: (count = 1) => {
      failRemaining = count
    },
    setAlwaysFail: (next: boolean) => {
      alwaysFail = next
    }
  }
}

afterEach(() => {
  resetDurableDraftRowsForTests()
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  vi.useRealTimers()
})

describe('durableDraftRow hide flush after failed writes', () => {
  it('retries a failed deferred write on hide after storage recovers and skips visible/clean rows', async () => {
    vi.useFakeTimers()
    const store = createMemoryBackend(null)
    const cleanStore = createMemoryBackend(null)
    let current: string | null = null
    const row = durableDraftRow('draft:chat:w1:1', {
      backend: () => store.backend,
      snapshot: () => current,
      restore: () => {}
    })
    const cleanRow = durableDraftRow('draft:chat:w1:clean', {
      backend: () => cleanStore.backend,
      snapshot: () => 'saved',
      restore: () => {}
    })

    await Promise.all([row.load(), cleanRow.load()])
    cleanRow.save('immediate')
    await cleanRow.load()
    expect(cleanStore.writes).toEqual(['saved'])

    store.failNext(1)
    current = 'unsent reply'
    row.save('deferred')
    await vi.advanceTimersByTimeAsync(250)
    await row.load()
    expect(store.writes).toEqual(['unsent reply'])
    expect(store.getStored()).toBeNull()

    setVisibility('visible')
    await row.load()
    expect(store.writes).toEqual(['unsent reply'])

    setVisibility('hidden')
    await Promise.all([row.load(), cleanRow.load()])
    expect(store.writes).toEqual(['unsent reply', 'unsent reply'])
    expect(store.getStored()).toBe('unsent reply')
    expect(cleanStore.writes).toEqual(['saved'])

    // A fresh page restores the recovered draft from the backing store.
    resetDurableDraftRowsForTests()
    const restored: unknown[] = []
    const reopened = durableDraftRow('draft:chat:w1:1', {
      backend: () => store.backend,
      snapshot: () => null,
      restore: (saved) => {
        restored.push(saved)
      }
    })
    await reopened.load()
    expect(restored).toEqual(['unsent reply'])
  })

  it('retries a failed clear on hide so an older draft does not return', async () => {
    const store = createMemoryBackend('old draft')
    let current: string | null = 'old draft'
    const row = durableDraftRow('draft:chat:w1:clear', {
      backend: () => store.backend,
      snapshot: () => current,
      restore: () => {}
    })

    await row.load()
    store.failNext(1)
    current = null
    row.save('immediate')
    await row.load()
    expect(store.writes).toEqual([null])
    expect(store.getStored()).toBe('old draft')

    setVisibility('hidden')
    await row.load()
    expect(store.writes).toEqual([null, null])
    expect(store.getStored()).toBeNull()

    resetDurableDraftRowsForTests()
    const restored: unknown[] = []
    const reopened = durableDraftRow('draft:chat:w1:clear', {
      backend: () => store.backend,
      snapshot: () => null,
      restore: (saved) => {
        restored.push(saved)
      }
    })
    await reopened.load()
    expect(restored).toEqual([])
  })

  it('retries a released row with a failed write on hide and releases it once saved', async () => {
    const store = createMemoryBackend(null)
    const onReleased = vi.fn()
    let current: string | null = null
    const key = 'draft:doc:w1:closed'
    const row = durableDraftRow(key, {
      backend: () => store.backend,
      snapshot: () => current,
      restore: () => {}
    })

    await row.load()
    store.failNext(1)
    current = 'closing draft'
    row.save('immediate')
    await row.load()

    releaseDurableDraftRow(key, onReleased)
    expect(onReleased).not.toHaveBeenCalled()

    setVisibility('hidden')
    await row.load()
    expect(store.getStored()).toBe('closing draft')
    expect(onReleased).toHaveBeenCalledTimes(1)
  })

  it('attempts a still-failing row once per hide event without scheduling a retry loop', async () => {
    vi.useFakeTimers()
    const store = createMemoryBackend(null)
    store.setAlwaysFail(true)
    let current: string | null = null
    const row = durableDraftRow('draft:chat:w1:stuck', {
      backend: () => store.backend,
      snapshot: () => current,
      restore: () => {}
    })

    await row.load()
    current = 'stuck draft'
    row.save('immediate')
    await row.load()
    expect(store.writes).toEqual(['stuck draft'])

    setVisibility('hidden')
    await row.load()
    expect(store.writes).toEqual(['stuck draft', 'stuck draft'])

    await vi.advanceTimersByTimeAsync(60_000)
    await row.load()
    expect(store.writes).toEqual(['stuck draft', 'stuck draft'])
  })
})
