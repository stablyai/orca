import { expect, it } from 'vitest'
import { indexAccountUsageObservations } from '../../agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../agent-usage/rate-limits/rate-limit-types'
import { previewCodexAccountSwitch } from './codex-switch-preview'

const now = 1_800_000_000_000
const hour = 60 * 60_000

function account(id: string) {
  return { id, managedHomePath: `/fixtures/${id}`, lastAuthenticatedAt: now - 4 * hour }
}

function spentReading(
  id: string,
  updatedAt: number,
  runtime: 'host' | 'wsl' = 'host'
): ProviderRateLimits {
  return {
    provider: 'codex',
    status: 'ok',
    error: null,
    updatedAt,
    session: { usedPercent: 100, resetsAt: now + hour, windowMinutes: 300, resetDescription: null },
    weekly: null,
    usageMetadata: {
      readingAccount: { accountId: id, runtime, wslDistro: runtime === 'wsl' ? 'Ubuntu' : null }
    }
  }
}

it('wraps from the active account and does not use stale or another runtime’s quota as a veto', () => {
  const input = {
    accounts: [
      account('wrapped'),
      account('active'),
      account('paused'),
      { ...account('guest'), managedHomePath: '//wsl.localhost/Ubuntu/home/fixture' },
      { ...account('signed-out'), signedOutAt: now - 3 * hour },
      account('cooling'),
      account('spent')
    ],
    order: ['wrapped', 'active', 'guest', 'paused', 'spent', 'cooling', 'signed-out'],
    activeId: 'active',
    isPaused: (id: string) => id === 'paused',
    cooldowns: { cooling: now + hour },
    observations: indexAccountUsageObservations(spentReading('wrapped', now, 'wsl'), [
      { accountId: 'wrapped', rateLimits: spentReading('wrapped', now - hour) },
      { accountId: 'spent', rateLimits: spentReading('spent', now) }
    ]),
    now
  }
  const skipped = [
    { id: 'guest', reason: 'wsl' },
    { id: 'paused', reason: 'paused' },
    { id: 'spent', reason: 'spent' },
    { id: 'cooling', reason: 'cooldown' },
    { id: 'signed-out', reason: 'signed-out' }
  ]
  expect(previewCodexAccountSwitch(input)).toEqual({
    next: { id: 'wrapped', quotaKnown: false },
    skipped
  })
  expect(previewCodexAccountSwitch({ ...input, accounts: input.accounts.slice(1) })).toEqual({
    next: null,
    skipped
  })
})

it('keeps an account-scoped sign-out until a later sign-in', () => {
  const signOut = {
    ...spentReading('backup', now - 2 * hour),
    status: 'error' as const,
    session: null,
    usageMetadata: {
      ...spentReading('backup', now).usageMetadata,
      signedOutAt: now - 2 * hour
    }
  }
  const input = {
    accounts: [account('backup')],
    order: undefined,
    activeId: null,
    isPaused: () => false,
    cooldowns: undefined,
    observations: indexAccountUsageObservations(signOut, null),
    now
  }
  expect(previewCodexAccountSwitch(input)).toEqual({
    next: null,
    skipped: [{ id: 'backup', reason: 'signed-out' }]
  })
  expect(
    previewCodexAccountSwitch({
      ...input,
      accounts: [{ ...account('backup'), lastAuthenticatedAt: now - hour }]
    })
  ).toEqual({ next: { id: 'backup', quotaKnown: false }, skipped: [] })
})

it('keeps a renewable Codex login eligible with unknown quota', () => {
  const reading = spentReading('backup', now)
  const observed: ProviderRateLimits = {
    ...reading,
    status: 'error',
    session: null,
    usageMetadata: { ...reading.usageMetadata, failureKind: 'stale-token' }
  }
  expect(
    previewCodexAccountSwitch({
      accounts: [account('backup')],
      order: undefined,
      activeId: null,
      isPaused: () => false,
      cooldowns: undefined,
      observations: indexAccountUsageObservations(observed, null),
      now
    })
  ).toEqual({ next: { id: 'backup', quotaKnown: false }, skipped: [] })
})
