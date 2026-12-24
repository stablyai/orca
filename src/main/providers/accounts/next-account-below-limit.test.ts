import { beforeEach, describe, expect, it, vi } from 'vitest'

import { indexAccountUsageObservations } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

const mocks = vi.hoisted(() => ({ resolve: vi.fn() }))

vi.mock('./next-account-resolution', () => ({ resolveNextHostAccount: mocks.resolve }))
vi.mock('./host-account-mutation-queue', () => ({ hostSelectionId: () => 'active' }))
vi.mock('./next-account-sign-in', () => ({ claudeRecoveryLogin: vi.fn() }))
vi.mock('../../claude-accounts/profiles/routing/claude-profile-installed-router', () => ({
  getClaudeProfileRouter: () => undefined
}))

import {
  selectNextClaudeAccountBelowLimit,
  type NextAccountBelowLimitSettings
} from './next-account-below-limit'

function account(
  id: string
): NonNullable<NextAccountBelowLimitSettings['claudeManagedAccounts']>[number] {
  return {
    id,
    email: `${id}@example.com`,
    managedAuthPath: `/accounts/${id}`,
    authMethod: 'subscription-oauth',
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }
}

const settings: NextAccountBelowLimitSettings = {
  claudeManagedAccounts: ['over', 'active', 'paused', 'free'].map(account),
  pausedAccounts: { claude: ['paused'] },
  accountCooldowns: { claude: { free: 5 } }
}

const request = {
  settings,
  observations: indexAccountUsageObservations<ProviderRateLimits>(null, []),
  eligibleAccountIds: ['paused', 'free'],
  launchEnv: {},
  now: 10
}

describe('selectNextClaudeAccountBelowLimit', () => {
  beforeEach(() => {
    mocks.resolve.mockReset().mockResolvedValue({ candidate: { id: 'free' } })
  })

  it('asks the usage-limit resolution about the eligible accounts only', async () => {
    await expect(selectNextClaudeAccountBelowLimit(request)).resolves.toBe('free')

    const input = mocks.resolve.mock.calls[0][0]
    expect(input.settings.claudeManagedAccounts.map((entry: { id: string }) => entry.id)).toEqual([
      'active',
      'paused',
      'free'
    ])
    expect(input.settings.pausedAccounts).toEqual(settings.pausedAccounts)
    expect(input.cooldowns).toEqual({ free: 5 })
    expect(input.activeAccount).toMatchObject({ id: 'active', home: '/accounts/active' })
  })

  it('keeps the account when the resolution finds none', async () => {
    mocks.resolve.mockResolvedValue({ reason: 'paused' })

    await expect(selectNextClaudeAccountBelowLimit(request)).resolves.toBeNull()
  })

  it('does nothing while an API key replaces the subscription login', async () => {
    await expect(
      selectNextClaudeAccountBelowLimit({ ...request, launchEnv: { ANTHROPIC_API_KEY: 'x' } })
    ).resolves.toBeNull()
    expect(mocks.resolve).not.toHaveBeenCalled()
  })
})
