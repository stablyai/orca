import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createSortOrderPersistCoalescer,
  SORT_ORDER_PERSIST_DEBOUNCE_MS,
  SORT_ORDER_PERSIST_MAX_WAIT_MS
} from './sort-order-persist-coalescer'

describe('createSortOrderPersistCoalescer', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('coalesces a rapid burst into one trailing write with the latest order', () => {
    const persist = vi.fn()
    const coalescer = createSortOrderPersistCoalescer(persist)

    coalescer.schedule(['a'])
    vi.advanceTimersByTime(200)
    coalescer.schedule(['a', 'b'])
    vi.advanceTimersByTime(200)
    coalescer.schedule(['b', 'a'])
    expect(persist).not.toHaveBeenCalled()

    vi.advanceTimersByTime(SORT_ORDER_PERSIST_DEBOUNCE_MS)
    expect(persist).toHaveBeenCalledTimes(1)
    expect(persist).toHaveBeenCalledWith(['b', 'a'])
  })

  it('flushes at maxWait during a sustained burst where updates arrive faster than debounceMs', () => {
    const persist = vi.fn()
    const coalescer = createSortOrderPersistCoalescer(persist)

    for (let step = 1; step <= 6; step += 1) {
      coalescer.schedule([`step-${step}`])
      vi.advanceTimersByTime(400)
    }

    // 5 * 400ms = 2000ms triggers the max-wait flush even though debounce keeps resetting every 400ms.
    expect(persist).toHaveBeenCalledTimes(1)
    expect(persist).toHaveBeenCalledWith(['step-5'])

    vi.advanceTimersByTime(SORT_ORDER_PERSIST_DEBOUNCE_MS)
    expect(persist).toHaveBeenCalledTimes(2)
    expect(persist).toHaveBeenLastCalledWith(['step-6'])
  })

  it('flushes pending order immediately on quit/beforeunload or Smart-to-Manual transition without double-writing', () => {
    const persist = vi.fn()
    const coalescer = createSortOrderPersistCoalescer(persist)

    coalescer.schedule(['latest-1', 'latest-2'])
    vi.advanceTimersByTime(100)
    coalescer.flush()

    expect(persist).toHaveBeenCalledTimes(1)
    expect(persist).toHaveBeenCalledWith(['latest-1', 'latest-2'])

    // Subsequent timer ticks and redundant flushes must not re-emit the already-flushed order.
    vi.advanceTimersByTime(SORT_ORDER_PERSIST_MAX_WAIT_MS * 2)
    coalescer.flush()
    expect(persist).toHaveBeenCalledTimes(1)
  })

  it('cancels pending writes when cleared', () => {
    const persist = vi.fn()
    const coalescer = createSortOrderPersistCoalescer(persist)

    coalescer.schedule(['a', 'b'])
    coalescer.cancel()
    vi.advanceTimersByTime(SORT_ORDER_PERSIST_MAX_WAIT_MS * 2)
    expect(persist).not.toHaveBeenCalled()
  })
})
