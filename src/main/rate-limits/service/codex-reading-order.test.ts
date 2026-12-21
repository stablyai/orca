import { expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { CodexReadingOrder } from './codex-reading-order'

it('accepts only the newest windows but honors the longest throttle for that account', () => {
  using _time = vi.spyOn(Date, 'now').mockReturnValue(1000)
  let deferred = 0
  const order = new CodexReadingOrder(
    () => 1,
    (at) => {
      deferred = at
    }
  )
  const limits: ProviderRateLimits = {
    provider: 'codex',
    session: null,
    weekly: { usedPercent: 10, windowMinutes: 10080, resetsAt: 5000, resetDescription: null },
    updatedAt: 1000,
    error: null,
    status: 'ok'
  }
  const busy = (retryAtMs: number): ProviderRateLimits => ({
    ...limits,
    weekly: null,
    error: 'busy',
    status: 'error',
    usageMetadata: { retryAtMs }
  })
  const slowSuccess = order.start()
  const slowThrottle = order.start()
  order.accept(order.start(), 'a', busy(3000), 1)
  expect(order.accept(slowSuccess, 'a', limits, 1)).toBeUndefined()
  expect(order.accept(order.start(), 'a', limits, 1)?.usageMetadata?.retryAtMs).toBe(3000)
  expect(order.accept(slowThrottle, 'a', busy(4000), 1)).toBeUndefined()
  expect(deferred).toBe(4000)
  expect(order.accept(order.start(), 'a', busy(2000), 1)?.usageMetadata?.retryAtMs).toBe(4000)
  expect(order.held('b')).toBe(false)
  _time.mockReturnValue(4000)
  expect(order.held('a')).toBe(false)
})
