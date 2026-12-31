import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { harness } from '../../antigravity/accounts/native-account-test-fixtures'
import { createAntigravityAccountUsageRecorderForService } from '../providers/antigravity/antigravity-account-usage'
import { fetchAntigravityRateLimits } from '../providers/antigravity/antigravity-usage-fetcher'
import { RateLimitService } from './rate-limit-service'

vi.mock('../providers/antigravity/antigravity-usage-fetcher', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchAntigravityRateLimits: vi.fn(async () => ({
    provider: 'antigravity',
    session: null,
    weekly: null,
    updatedAt: 1,
    error: 'agy failed',
    status: 'error'
  }))
}))

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

// PR #96528: every settings listing started agy again while the first saved account had no reading.
it('starts agy once for the first saved account, not again on each listing', async () => {
  const { service } = harness()
  const rateLimits = new RateLimitService()
  rateLimits.setAntigravityAccountUsageRecorder(
    createAntigravityAccountUsageRecorderForService(service)
  )
  const list = async () => {
    await rateLimits.syncAntigravityAccountsSnapshot(undefined, { refreshIfActiveChanged: true })
    await vi.advanceTimersByTimeAsync(0)
  }
  await list()
  expect(fetchAntigravityRateLimits).not.toHaveBeenCalled()

  await service.addCurrentAccount()
  await list()
  await list()
  await list()
  expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(1)
})
