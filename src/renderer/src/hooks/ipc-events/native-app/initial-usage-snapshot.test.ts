import { expect, it } from 'vitest'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { RateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { createInitialUsageSnapshot } from './initial-usage-snapshot'

it('retries a rejected snapshot without losing usage received during the failed read', async () => {
  let snapshot = Promise.withResolvers<RateLimitState>()
  let watching = true
  const published: RateLimitState[] = []
  const initial = createInitialUsageSnapshot(
    () => snapshot.promise,
    (state) => published.push(state),
    () => {
      watching = false
    }
  )
  const attempt = initial.read()
  const reading = {
    provider: 'claude',
    status: 'ok',
    updatedAt: 1,
    session: null,
    weekly: null,
    error: null
  } as const
  initial.remember([
    { provider: 'claude', accountId: null, isFetching: false, rateLimits: reading }
  ])
  snapshot.reject(new Error('offline'))
  await attempt
  expect(watching).toBe(true)

  snapshot = Promise.withResolvers<RateLimitState>()
  const retry = initial.read()
  expect(initial.read()).toBeUndefined()
  snapshot.resolve(createEmptyRateLimitState())
  await retry
  expect(watching).toBe(false)
  expect(published).toEqual([createEmptyRateLimitState({ claude: reading })])
})

it('keeps a full push when the startup read resolves later', async () => {
  const snapshot = Promise.withResolvers<RateLimitState>()
  const published: RateLimitState[] = []
  const initial = createInitialUsageSnapshot(
    () => snapshot.promise,
    (state) => published.push(state),
    () => {}
  )
  const attempt = initial.read()
  const pushed = createEmptyRateLimitState({ grokAuthConfigured: true })
  initial.push(pushed)
  snapshot.resolve(createEmptyRateLimitState())
  await attempt
  expect(published).toEqual([pushed])
})
