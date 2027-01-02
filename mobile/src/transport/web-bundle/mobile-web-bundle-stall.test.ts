import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { nextStallCheck } from './mobile-web-bundle-stall'

beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }))
afterEach(() => vi.useRealTimers())

it('gives up on a window at 90 s however recently part of one arrived', () => {
  const startedAt = Date.now()
  let heardAt = startedAt
  const client = { getLastBulkPartAt: () => heardAt }
  let next: ReturnType<typeof nextStallCheck> = { delayMs: 30_000, quietSince: startedAt }
  while (next !== null) {
    vi.advanceTimersByTime(next.delayMs)
    heardAt = Date.now() - 1_000
    next = nextStallCheck(client, next.quietSince, 0)
  }
  expect(Date.now() - startedAt).toBe(90_000)
})

it('gives up at 30 s on a host that answers health checks but never sends the bundle', () => {
  const quietSince = Date.now()
  vi.advanceTimersByTime(30_000)
  const client = {
    getLastInboundAt: () => Date.now() - 1_000,
    getLastBulkPartAt: () => null
  }
  expect(nextStallCheck(client, quietSince, 0)).toBeNull()
})
