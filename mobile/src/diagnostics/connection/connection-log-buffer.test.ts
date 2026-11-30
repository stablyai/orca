import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createConnectionLogStore } from './connection-log-buffer'
import type { ConnectionLogEntry } from './connection-log-types'

const failure = (ts: number): ConnectionLogEntry => ({
  id: `fail-${ts}`,
  ts,
  level: 'error',
  code: 'relay-dial-failed',
  path: 'relay',
  relayCloseCode: 4404,
  message: 'Relay: relay dial failed',
  detail: 'RelayOuterError: relay_outer_4404'
})

describe('connection log repeat folding', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('folds a retry loop into one counted entry and caps its writes', async () => {
    const save = vi.fn(async () => {})
    const store = createConnectionLogStore(200, { load: async () => [], save })
    store.append('h', failure(1))
    await vi.advanceTimersByTimeAsync(0)
    for (let ts = 2; ts <= 100; ts++) {
      store.append('h', { ...failure(ts), id: 'other', level: 'info', message: 'Relay: deferred' })
      store.append('h', failure(ts))
      await vi.advanceTimersByTimeAsync(0)
    }
    const entries = store.get('h')
    expect(entries).toHaveLength(2)
    expect(entries.at(-1)).toMatchObject({ id: 'fail-1', ts: 100, firstTs: 1, repeatCount: 100 })
    expect(save).toHaveBeenCalledTimes(2)

    await store.flush()
    expect(save).toHaveBeenLastCalledWith('h', entries)

    store.append('h', { ...failure(101), level: 'success', message: 'connected', code: undefined })
    store.append('h', failure(102))
    expect(store.get('h')).toHaveLength(4)
  })
})
