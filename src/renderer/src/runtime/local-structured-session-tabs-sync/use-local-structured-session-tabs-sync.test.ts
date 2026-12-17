// @vitest-environment happy-dom

import { expect, it, vi } from 'vitest'
import { connectLocalStructuredSessionTabs } from './use-local-structured-session-tabs-sync'

it('recovers from repeated load failures with a single subscription until disposal', async () => {
  vi.useFakeTimers()
  let failures = 3
  let live = 0
  const dispose = connectLocalStructuredSessionTabs(async () => {
    if (failures-- > 0) {
      throw new Error('offline')
    }
    return {
      startLocalStructuredSessionTabsSync: async ({ setUnsubscribe }) => {
        live++
        setUnsubscribe(() => live--)
      }
    }
  })
  try {
    await vi.advanceTimersByTimeAsync(60_000)
    window.dispatchEvent(new Event('online'))
    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(live).toBe(1)
    dispose()
    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(live).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})
