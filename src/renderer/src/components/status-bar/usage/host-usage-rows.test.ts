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
    ['claude', 'b', 'b@example.com', false],
    ['claude:a', 'a', 'Side project', true],
    ['claude:claude-system-default', null, 'me@example.com', true],
    ['cursor', null, null, false]
  ])
  // A null id is the System default login; a host that predates the field reads as its active account.
  expect(
    labels(hostUsageRows([reading('claude', null)], { claude: { roster, inactiveAccounts: [] } }))
  ).toEqual([['claude', null, 'me@example.com', false]])
  expect(
    labels(hostUsageRows([reading('claude')], { claude: { roster, inactiveAccounts: [] } }))
  ).toEqual([['claude', 'a', 'Side project', false]])
  // With a single System default login the row stays unlabelled, as in the focused roster.
  const single = {
    claude: { roster: { ...roster, accounts: [], activeAccountId: null }, inactiveAccounts: [] }
  }
  expect(labels(hostUsageRows([reading('claude', null)], single))).toEqual([
    ['claude', null, null, false]
  ])
})
