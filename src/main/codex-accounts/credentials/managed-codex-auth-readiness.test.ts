import { expect, it, vi } from 'vitest'
import { createCodexAuthJson } from '../runtime-home/runtime-home-service-test-harness'
import { waitForNamedCodexAuth } from './managed-codex-auth-readiness'

it.each([false, true])(
  'reads a restored credential only for a live retry (live=%s)',
  async (live) => {
    vi.useFakeTimers()
    try {
      let contents = '{}'
      let current = true
      const read = vi.fn(async () => contents)
      const waiting = waitForNamedCodexAuth(read, () => current)
      await vi.advanceTimersByTimeAsync(0)
      current = live
      contents = createCodexAuthJson('a@synthetic.test', 'a', 'new')
      await vi.advanceTimersToNextTimerAsync()
      expect(await waiting).toBe(live)
      expect(read.mock.calls).toHaveLength(live ? 2 : 1)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  }
)
