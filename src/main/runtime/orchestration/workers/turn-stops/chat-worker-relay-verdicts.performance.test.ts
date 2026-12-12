// Perf contract: relay verdicts for restart-failed workers stayed cached after the minute they serve,
// so main kept one entry per worker that ever failed in a burst (#52857).

import { afterEach, expect, it, vi } from 'vitest'
import {
  cachedRelayVerdictCount,
  RELAY_ASK_INTERVAL_MS,
  sharedRelayVerdict
} from './chat-worker-relay-verdicts'

afterEach(() => {
  vi.useRealTimers()
})

it('shares one ask per worker and keeps no verdict past its minute, at 100 and 1,000 workers', () => {
  vi.useFakeTimers()
  for (const workers of [100, 1_000]) {
    let asked = 0
    const ask = () => {
      asked++
      return Promise.resolve('unverifiable' as const)
    }
    for (let round = 0; round < 3; round++) {
      for (let index = 0; index < workers; index++) {
        void sharedRelayVerdict(`session-${index}`, ask)
      }
    }
    expect(asked).toBe(workers)
    expect(cachedRelayVerdictCount()).toBe(workers)
    vi.advanceTimersByTime(RELAY_ASK_INTERVAL_MS)
    expect(cachedRelayVerdictCount()).toBe(0)
  }
})
