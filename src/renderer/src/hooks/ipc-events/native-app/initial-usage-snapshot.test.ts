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

it('keeps the newer selected reading when a saved login shares the host System default', async () => {
  const { initial, published, snapshot, attempt } = setup()
  const slot = { accountId: null, runtime: 'host', wslDistro: null } as const
  const selected = { provider: 'claude', accountId: null, isFetching: false } as const
  initial.remember([
    { ...selected, rateLimits: reading(30, slot) },
    { ...selected, rateLimits: reading(40, { ...slot, accountId: 'other' }) }
  ])
  snapshot.resolve(
    createEmptyRateLimitState({
      claude: reading(20, slot),
      inactiveClaudeAccounts: [
        {
          accountId: 'claude-system-default',
          rateLimits: reading(20, slot),
          updatedAt: 20,
          isFetching: false
        }
      ]
    })
  )
  await attempt
  expect(published[0].claude?.updatedAt).toBe(30)
  expect(published[0].inactiveClaudeAccounts[0].updatedAt).toBe(20)
})

it('keeps newer usage for the Ubuntu slot resolved by an unnamed WSL target on retry', async () => {
  const { initial, published, attempt, disconnect } = setup()
  const ubuntu = { accountId: null, runtime: 'wsl', wslDistro: 'Ubuntu' } as const
  const active = { provider: 'claude', accountId: null, isFetching: false } as const
  const usage = (updatedAt: number, usedPercent: number) => ({
    ...reading(updatedAt, ubuntu),
    session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null }
  })
  const retry = disconnect()
  await attempt
  initial.setDemand(false)
  const pending = initial.setDemand(true)
  initial.remember([
    { ...active, rateLimits: usage(20, 65) },
    { ...active, rateLimits: reading(30, { ...ubuntu, wslDistro: 'Debian' }) },
    { ...active, rateLimits: reading(40, { ...ubuntu, accountId: 'other' }) },
    { ...active, rateLimits: reading(50, { ...ubuntu, wslDistro: null }) }
  ])
  retry.resolve(
    createEmptyRateLimitState({
      claudeTarget: { runtime: 'wsl', wslDistro: null },
      claude: usage(10, 21)
    })
  )
  await pending
  expect(published[0].claude?.session?.usedPercent).toBe(65)
})

it('settles a first live report against a fresh snapshot when the default was unnamed', async () => {
  const claudeTarget = { runtime: 'wsl', wslDistro: null } as const
  const live = reading(20, { accountId: null, runtime: 'wsl', wslDistro: 'Ubuntu' })
  let state = createEmptyRateLimitState({ claudeTarget })
  const published: RateLimitState[] = []
  const initial = createInitialUsageSnapshot(
    async () => state,
    (snapshot) => published.push(snapshot),
    () => {}
  )
  const pending = initial.setDemand(true)
  state = { ...state, claude: live }
  initial.remember([{ provider: 'claude', accountId: null, isFetching: false, rateLimits: live }])
  await pending
  expect(published).toEqual([state])
})

it('keeps a newer inactive host reading across a retry with WSL selected', async () => {
  const { initial, published, attempt, disconnect } = setup()
  const host = { accountId: 'local', runtime: 'host', wslDistro: null } as const
  const row = { accountId: 'local', isFetching: false }
  const usage = (updatedAt: number, usedPercent: number) => ({
    ...reading(updatedAt, host),
    session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null }
  })
  const retry = disconnect()
  await attempt
  initial.setDemand(false)
  const pending = initial.setDemand(true)
  const snapshot = createEmptyRateLimitState({
    claudeTarget: { runtime: 'wsl', wslDistro: 'Ubuntu' },
    inactiveClaudeAccounts: [{ ...row, rateLimits: usage(10_000, 34), updatedAt: 10_000 }]
  })
  initial.remember([
    { ...row, provider: 'claude', rateLimits: usage(20_000, 38) },
    { ...row, provider: 'claude', accountId: null, rateLimits: usage(30_000, 42) }
  ])
  retry.resolve(snapshot)
  await pending
  expect(published[0].claude).toBeNull()
  expect(published[0].inactiveClaudeAccounts[0].rateLimits?.session?.usedPercent).toBe(38)
})

it('keeps a full push when the startup read resolves later', async () => {
  const { initial, published, snapshot, attempt } = setup()
  const pushed = createEmptyRateLimitState({ grokAuthConfigured: true })
  initial.push(pushed)
  snapshot.resolve(createEmptyRateLimitState())
  await attempt
  expect(published).toEqual([pushed])
})
