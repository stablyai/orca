import { expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { hostUsageRows } from './host-usage-rows'

const reading = (
  provider: ProviderRateLimits['provider'],
  accountId?: string | null
): ProviderRateLimits => ({
  provider,
  session: { usedPercent: 10, windowMinutes: 300, resetsAt: 1, resetDescription: null },
  weekly: null,
  updatedAt: 1,
  status: 'ok',
  error: null,
  ...(accountId === undefined
    ? {}
    : { usageMetadata: { readingAccount: { accountId, runtime: 'host', wslDistro: null } } })
})
const account = (id: string, email: string, displayName?: string) => ({
  id,
  email,
  displayName,
  authMethod: 'subscription-oauth',
  createdAt: 0,
  updatedAt: 0,
  lastAuthenticatedAt: 0
})
const roster = {
  accounts: [account('a', 'a@example.com', 'Side project'), account('b', 'b@example.com')],
  activeAccountId: 'a',
  systemDefaultEmail: 'me@example.com'
}
const inactive = (accountId: string) => ({
  accountId,
  rateLimits: reading('claude'),
  updatedAt: 1,
  isFetching: false
})
const labels = (rows: ReturnType<typeof hostUsageRows>) =>
  rows.map((row) => [row.key, row.accountId, row.accountLabel, row.inactive])

it('names the account each reading came from, once per account', () => {
  const accounts = {
    claude: {
      roster,
      inactiveAccounts: [inactive('a'), inactive('b'), inactive('claude-system-default')]
    }
  }
  expect(labels(hostUsageRows([reading('claude', 'b'), reading('cursor')], accounts))).toEqual([
    ['claude', 'b', 'b@example.com', true],
    ['claude:a', 'a', 'Side project', false],
    ['claude:claude-system-default', null, 'me@example.com', true],
    ['cursor', null, null, false]
  ])
  // Only explicit host metadata identifies the system-default login.
  expect(
    labels(
      hostUsageRows([reading('claude', null)], { claude: { roster, inactiveAccounts: [] } })
    ).slice(0, 1)
  ).toEqual([['claude', null, 'me@example.com', true]])
  expect(
    labels(hostUsageRows([reading('claude')], { claude: { roster, inactiveAccounts: [] } })).slice(
      0,
      1
    )
  ).toEqual([['claude', null, null, false]])
  // A verified default can be named even if it is the only login.
  const single = {
    claude: { roster: { ...roster, accounts: [], activeAccountId: null }, inactiveAccounts: [] }
  }
  expect(labels(hostUsageRows([reading('claude', null)], single))).toEqual([
    ['claude', null, 'me@example.com', false]
  ])
})

it('does not label an unknown saved account as the system default', () => {
  const [row] = hostUsageRows([reading('claude', 'missing')], {
    claude: { roster, inactiveAccounts: [] }
  })
  expect(row.accountLabel).toBeNull()
})

it('does not label a WSL default reading with the desktop default', () => {
  const limits = reading('claude', null)
  limits.usageMetadata!.readingAccount!.runtime = 'wsl'
  const [row] = hostUsageRows([limits], { claude: { roster, inactiveAccounts: [] } })
  expect(row.accountLabel).toBeNull()
})

it('does not identify an account when its roster is unavailable', () => {
  const [row] = hostUsageRows([reading('claude', null)], {
    claude: { roster, inactiveAccounts: [], rosterKnown: false }
  })
  expect(row.accountLabel).toBeNull()
})

it('does not guess an active account for an older reading without metadata', () => {
  const [row] = hostUsageRows([reading('claude')], { claude: { roster, inactiveAccounts: [] } })
  expect(row.accountLabel).toBeNull()
})

it('shows configured accounts with unavailable or loading readings even without a selected provider', () => {
  const now = 1_800_000_000_000
  const rows = hostUsageRows(
    [],
    {
      claude: {
        roster,
        inactiveAccounts: [{ accountId: 'a', rateLimits: null, updatedAt: 0, isFetching: true }]
      }
    },
    now
  )
  expect(rows.map((row) => [row.accountId, row.limits.status])).toEqual([
    ['a', 'fetching'],
    ['b', 'unavailable']
  ])
})

it('does not show an old inactive reading as current usage', () => {
  const now = 1_800_000_000_000
  const old = { ...reading('claude'), updatedAt: now - 31 * 60_000 }
  const rows = hostUsageRows(
    [reading('claude', 'b')],
    {
      claude: {
        roster,
        inactiveAccounts: [
          { accountId: 'a', rateLimits: old, updatedAt: old.updatedAt, isFetching: false }
        ]
      }
    },
    now
  )
  const row = rows.find((item) => item.accountId === 'a')!
  expect([row.limits.session, row.snapshotState, row.lastUpdatedAt]).toEqual([
    null,
    'stale',
    old.updatedAt
  ])
})

it('does not show a failed cached reading as current usage', () => {
  const now = 1_800_000_000_000
  const failed = {
    ...reading('claude'),
    updatedAt: now - 60_000,
    status: 'error' as const,
    error: 'refresh failed'
  }
  const rows = hostUsageRows(
    [reading('claude', 'b')],
    {
      claude: {
        roster,
        inactiveAccounts: [
          { accountId: 'a', rateLimits: failed, updatedAt: failed.updatedAt, isFetching: false }
        ]
      }
    },
    now
  )
  const row = rows.find((item) => item.accountId === 'a')!
  expect([row.limits.session, row.snapshotState, row.lastUpdatedAt]).toEqual([
    null,
    'error',
    failed.updatedAt
  ])
})

it('does not render an errored selected account snapshot as a current meter', () => {
  const now = 1_800_000_000_000
  const failed = {
    ...reading('claude', 'a'),
    updatedAt: now - 60_000,
    status: 'error' as const,
    error: 'refresh failed'
  }
  const [row] = hostUsageRows([failed], { claude: { roster, inactiveAccounts: [] } }, now)
  expect([row.limits.session, row.snapshotState, row.lastUpdatedAt]).toEqual([
    null,
    'error',
    failed.updatedAt
  ])
})

it('does not label an inactive WSL default snapshot as the desktop default', () => {
  const now = 1_800_000_000_000
  const wsl = { ...reading('claude', null), updatedAt: now }
  wsl.usageMetadata!.readingAccount!.runtime = 'wsl'
  const rows = hostUsageRows(
    [reading('claude', 'a')],
    {
      claude: {
        roster,
        inactiveAccounts: [
          { accountId: 'claude-system-default', rateLimits: wsl, updatedAt: now, isFetching: false }
        ]
      }
    },
    now
  )
  expect(rows.find((row) => row.key === 'claude:claude-system-default')?.accountLabel).toBeNull()
})

it('schedules reset-credit expiry only while credits are available', async () => {
  const { hostUsageClockTimes } = await import('./host-usage-rows')
  const expiry = 1_800_000_100_000
  const base = reading('codex')
  const times = [0, 1, 2].map((count) =>
    hostUsageClockTimes([
      { ...base, rateLimitResetCredits: { availableCount: count, nextExpiresAt: expiry } }
    ]).includes(expiry)
  )
  expect(times).toEqual([false, true, true])
})

it('suppresses cached meters when the provider reports usage unavailable', () => {
  const now = 1_800_000_000_000
  const unavailable = { ...reading('claude', 'a'), updatedAt: now, status: 'unavailable' as const }
  const [row] = hostUsageRows([unavailable], { claude: { roster, inactiveAccounts: [] } }, now)
  expect([row.limits.session, row.snapshotState]).toEqual([null, 'unavailable'])
})
