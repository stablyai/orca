import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestStore } from '../../testing/app-store-test-fixture'

afterEach(() => {
  vi.useRealTimers()
})

describe('confirmPinnedTabClose', () => {
  it('reports a click the inter-request guard drops, so callers skip its side effects', () => {
    vi.useFakeTimers()
    const store = createTestStore()
    const first = vi.fn()
    const second = vi.fn()
    store.getState().requestPinnedTabCloseConfirm({ tabLabel: 'a', onConfirm: first })
    store
      .getState()
      .requestPinnedTabCloseConfirm({ tabLabel: 'b', unpinned: true, onConfirm: second })

    expect(store.getState().confirmPinnedTabClose()).toBe(true)
    expect(first).toHaveBeenCalledOnce()

    // The queued request just appeared; a click inside the guard is dropped.
    expect(store.getState().confirmPinnedTabClose()).toBe(false)
    expect(second).not.toHaveBeenCalled()

    vi.advanceTimersByTime(400)
    expect(store.getState().confirmPinnedTabClose()).toBe(true)
    expect(second).toHaveBeenCalledOnce()
    expect(store.getState().confirmPinnedTabClose()).toBe(false)
  })
})
