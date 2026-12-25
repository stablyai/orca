import { expect, it } from 'vitest'
import type { ClaudeManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { indexAccountUsageObservations } from '../../../../shared/agent-usage/rate-limits/account-usage-observations'
import { switchTargetHold } from './switch-target-hold'

const NOW = 1_700_000_000_000
const HOUR = 3_600_000
const RESET = NOW + 2 * HOUR

function staleSpent(accountId: string | null, updatedAt: number): ProviderRateLimits {
  return {
    provider: 'claude',
    status: 'ok',
    error: null,
    updatedAt,
    session: null,
    weekly: {
      usedPercent: 100,
      resetsAt: RESET,
      windowMinutes: 10080,
      resetDescription: null
    },
    usageMetadata: {
      readingAccount: { accountId, runtime: 'host', wslDistro: null }
    }
  }
}

function targetHold(lastAuthenticatedAt: number, readingAccountId: string | null = 'a') {
  const account: ClaudeManagedAccount = {
    id: 'a',
    email: 'a@example.test',
    managedAuthPath: '/tmp/a',
    authMethod: 'subscription-oauth',
    createdAt: 0,
    updatedAt: 0,
    lastAuthenticatedAt
  }
  const settings = {
    activeClaudeManagedAccountId: 'a',
    claudeManagedAccounts: [account]
  }
  const observations = indexAccountUsageObservations(
    staleSpent(readingAccountId, NOW - 10 * HOUR),
    []
  )
  const service = {
    cachedAccountUsage: () => observations,
    cachedAntigravityAccounts: () => [],
    cachedUsageRevision: () => 1
  }
  return switchTargetHold(
    'claude',
    () => settings,
    () => service
  )
}

it('holds a selected account whose stale reading still shows a spent window until its reset', () => {
  expect(targetHold(NOW - 20 * HOUR)('a', undefined, NOW)).toBe(RESET)
})

it('lets an account signed in again ignore a stale reading taken before the sign-in', () => {
  expect(targetHold(NOW)('a', undefined, NOW)).toBeUndefined()
})

it('keeps a stale System Default reading fresh-only, whatever the selected account signed in', () => {
  expect(targetHold(NOW - 20 * HOUR, null)(null, undefined, NOW)).toBeUndefined()
})
