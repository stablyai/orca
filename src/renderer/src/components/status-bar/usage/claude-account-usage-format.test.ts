import { expect, it } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeManagedAccountSummary } from '../../../../../shared/agent-accounts/managed-account-types'
import { getClaudeAccountUsageReadings, withoutResetWindows } from './claude-account-usage-format'

function account(id: string, email: string, displayName: string): ClaudeManagedAccountSummary {
  return {
    id,
    email,
    displayName,
    authMethod: 'subscription-oauth',
    createdAt: 0,
    updatedAt: 0,
    lastAuthenticatedAt: 0
  }
}

const SESSION: RateLimitWindow = {
  usedPercent: 14,
  windowMinutes: 300,
  resetsAt: null,
  resetDescription: null
}

const READING: ProviderRateLimits = {
  provider: 'claude',
  session: SESSION,
  weekly: { usedPercent: 20, windowMinutes: 10080, resetsAt: null, resetDescription: null },
  updatedAt: 1,
  error: null,
  status: 'ok'
}

// A failed read, and a covered record read from System default's login, are not the account's own usage.
const OTHER_READINGS: Partial<Record<string, ProviderRateLimits>> = {
  'acct-error': { ...READING, status: 'error' },
  'acct-covered': {
    ...READING,
    usageMetadata: { readingAccount: { accountId: null, runtime: 'host', wslDistro: null } }
  }
}

it('names unused accounts with their own reading, once per login, never by email or id', () => {
  const accounts = [
    account('acct-active', 'active@example.com', 'Active'),
    account('acct-wsl', 'wsl@example.com', 'Distro'),
    account('acct-duplicate', 'active@example.com', 'Duplicate'),
    account('acct-error', 'error@example.com', 'Error'),
    account('acct-covered', 'covered@example.com', 'Covered'),
    account('acct-named', 'named@example.com', 'Work'),
    account('acct-long', 'long@example.com', 'A very long account name'),
    account('acct-email-name', 'mail@example.com', 'mail@example.com'),
    account('acct-unread', 'unread@example.com', 'Unread')
  ]
  const readings = getClaudeAccountUsageReadings(
    {
      accounts,
      activeAccountId: 'acct-active',
      activeAccountIdsByRuntime: { host: 'acct-active', wsl: { Ubuntu: 'acct-wsl' } }
    },
    accounts
      .filter((a) => a.id !== 'acct-unread')
      .map((a) => ({
        accountId: a.id,
        rateLimits: OTHER_READINGS[a.id] ?? READING,
        updatedAt: 1,
        isFetching: false
      }))
  )

  const aliases = readings.map((reading) => reading.alias)
  expect(aliases.slice(0, 2)).toEqual(['Work', 'A very long acc…'])
  expect(aliases[2]).toMatch(/^#[0-9a-z]{4}$/)
  expect(aliases).toHaveLength(3)
  for (const alias of aliases) {
    expect(alias).not.toContain('@')
    expect(alias).not.toContain('acct-')
  }
  const afterReset = withoutResetWindows({ ...READING, session: { ...SESSION, resetsAt: 5 } }, 5)
  expect(afterReset).toMatchObject({ session: null, weekly: READING.weekly })
})
