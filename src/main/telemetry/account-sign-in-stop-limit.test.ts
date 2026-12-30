import { afterEach, expect, it, vi } from 'vitest'
import { createSignInTracker } from './account-sign-in-telemetry'

afterEach(() => {
  vi.useRealTimers()
})

it('gives up at quit after ten seconds on a cancelled login that cannot end', async () => {
  vi.useFakeTimers()
  const tracker = createSignInTracker('claude', () => [])
  tracker.begin().setCancel(() => true)
  const stopped = vi.fn()
  void tracker.stop().then(stopped)
  await vi.advanceTimersByTimeAsync(9_999)
  expect(stopped).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(stopped).toHaveBeenCalledOnce()
})
