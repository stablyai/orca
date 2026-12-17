import { expect, it } from 'vitest'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type {
  ProviderRateLimits,
  RateLimitState,
  UsageReadingAccount
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { createInitialUsageSnapshot } from './initial-usage-snapshot'

function reading(updatedAt: number, readingAccount?: UsageReadingAccount): ProviderRateLimits {
  return {
    provider: 'claude',
    status: 'ok',
    updatedAt,
    session: null,
    weekly: null,
    error: null,
    ...(readingAccount && { usageMetadata: { readingAccount } })
  }
}

function setup() {
  let snapshot = Promise.withResolvers<RateLimitState>()
  const published: RateLimitState[] = []
  const initial = createInitialUsageSnapshot(
    () => snapshot.promise,
    (state) => published.push(state),
    () => {}
  )
  const attempt = initial.setDemand(true)
  return {
    initial,
    published,
    attempt,
    snapshot,
    disconnect() {
      snapshot.reject(new Error('offline'))
      snapshot = Promise.withResolvers<RateLimitState>()
      return snapshot
    }
  }
}

it('honors reactivation during a failing read and keeps a reading missing from the retry', async () => {
  const { initial, published, attempt, disconnect } = setup()
  initial.remember([
    { provider: 'claude', accountId: null, isFetching: false, rateLimits: reading(10) }
  ])
  initial.setDemand(false)
  initial.setDemand(true)
  const retry = disconnect()
  retry.resolve(createEmptyRateLimitState())
  await attempt
  expect(published).toEqual([createEmptyRateLimitState({ claude: reading(10) })])
})

it('keeps newer snapshot usage and replays only fresher deltas for the same account and runtime', async () => {
  const { initial, published, attempt, disconnect } = setup()
  const account = { accountId: 'saved', runtime: 'host', wslDistro: null } as const
  const guest = { ...account, runtime: 'wsl', wslDistro: 'Ubuntu' } as const
  const active = { provider: 'claude', accountId: null, isFetching: false } as const
  const inactive = { ...active, accountId: 'saved' }
  initial.remember([
    { ...active, rateLimits: reading(10) },
    { ...inactive, rateLimits: reading(30, account) },
    { ...inactive, rateLimits: reading(40, guest) },
    { ...active, rateLimits: reading(50, account) }
  ])
  const retry = disconnect()
  await attempt
  initial.setDemand(false)
  const pending = initial.setDemand(true)
  retry.resolve(
    createEmptyRateLimitState({
      claude: reading(20),
      inactiveClaudeAccounts: [
        { accountId: 'saved', rateLimits: reading(20, account), updatedAt: 20, isFetching: false }
      ]
    })
  )
  await pending
  expect(published[0].claude).toEqual(reading(20))
  expect(published[0].inactiveClaudeAccounts[0].rateLimits).toEqual(reading(30, account))
})

it('keeps a full push when the startup read resolves later', async () => {
  const { initial, published, snapshot, attempt } = setup()
  const pushed = createEmptyRateLimitState({ grokAuthConfigured: true })
  initial.push(pushed)
  snapshot.resolve(createEmptyRateLimitState())
  await attempt
  expect(published).toEqual([pushed])
})
