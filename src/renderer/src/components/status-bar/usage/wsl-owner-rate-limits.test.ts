import { expect, it, onTestFinished, vi } from 'vitest'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type {
  ProviderRateLimits,
  UsageReadingAccount
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { wslOwnerRateLimits } from './wsl-owner-rate-limits'

it('isolates inactive Codex previews by provider, account and named WSL distro across recovery', () => {
  const now = 1_800_000_000_000
  vi.useFakeTimers({ now })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const slot = (accountId: string): UsageReadingAccount => ({
    accountId,
    runtime: 'wsl',
    wslDistro: 'ubuntu'
  })
  const entry = (
    accountId: string,
    usedPercent: number,
    overrides: Partial<ProviderRateLimits> = {}
  ) => ({
    accountId,
    isFetching: false,
    updatedAt: now,
    rateLimits: {
      provider: 'codex' as const,
      status: 'ok' as const,
      updatedAt: now,
      error: null,
      weekly: null,
      session: { usedPercent, windowMinutes: 300, resetsAt: now + 60000, resetDescription: null },
      usageMetadata: { readingAccount: slot(accountId) },
      ...overrides
    }
  })
  const none = { kind: 'value', reading: null } as const
  const read = (failed: boolean) =>
    wslOwnerRateLimits(
      createEmptyRateLimitState({
        inactiveCodexAccounts: [
          entry('A', 20),
          entry('B', 20, failed ? { status: 'error' } : {}),
          entry('C', 80),
          entry('wrong', 99, { usageMetadata: { readingAccount: slot('A') } }),
          entry('other', 99, {
            usageMetadata: { readingAccount: { ...slot('other'), wslDistro: 'Other' } }
          }),
          entry('host', 99, {
            usageMetadata: {
              readingAccount: { accountId: 'host', runtime: 'host', wslDistro: null }
            }
          }),
          entry('mismatch', 99, {
            usageMetadata: { readingAccount: slot('mismatch'), attemptedAccount: slot('B') }
          }),
          entry('reset', 99, {
            weekly: { usedPercent: 99, windowMinutes: 10080, resetsAt: now, resetDescription: null }
          }),
          entry('old', 99, { updatedAt: now - 3600000 }),
          entry('unknown', 99, { usageMetadata: {} }),
          entry('different', 99, { provider: 'claude' })
        ]
      }),
      'Ubuntu',
      { claude: none, codex: none, antigravity: none },
      { ownerLabel: 'Ubuntu', notShown: '-' }
    )
  const initial = read(true)
  expect(initial.inactiveCodexAccounts.map((a) => a.accountId)).toEqual(['A', 'C'])
  expect(
    read(false).inactiveCodexAccounts.map((a) => [a.accountId, a.rateLimits?.session?.usedPercent])
  ).toEqual([
    ['A', 20],
    ['B', 20],
    ['C', 80]
  ])
})
