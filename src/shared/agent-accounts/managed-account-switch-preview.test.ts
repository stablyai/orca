import { expect, it } from 'vitest'
import { indexAccountUsageObservations } from '../agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../agent-usage/rate-limits/rate-limit-types'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from './host-system-default-usage'
import { previewManagedAccountSwitch } from './managed-account-switch-preview'

it('uses the Fable limit for Fable recovery and skips a second Claude account on the current default login', () => {
  const now = 1_800_000_000_000
  const input = {
    accounts: [
      { id: 'default-copy', host: true, lastAuthenticatedAt: now, runsOnSystemDefault: true },
      { id: 'fable-spent', host: true, lastAuthenticatedAt: now },
      { id: 'backup', host: true, lastAuthenticatedAt: now }
    ],
    activeId: null,
    order: undefined,
    isPaused: () => false,
    cooldowns: undefined,
    systemDefaultId: HOST_SYSTEM_DEFAULT_USAGE_IDS.claude,
    observations: indexAccountUsageObservations<ProviderRateLimits>(null, [
      {
        accountId: 'fable-spent',
        rateLimits: {
          provider: 'claude',
          status: 'ok',
          error: null,
          updatedAt: now,
          session: null,
          weekly: null,
          fableWeekly: {
            usedPercent: 100,
            resetsAt: now + 60_000,
            windowMinutes: 10080,
            resetDescription: null
          },
          usageMetadata: {
            readingAccount: { accountId: 'fable-spent', runtime: 'host', wslDistro: null }
          }
        }
      }
    ]),
    now
  }
  expect(previewManagedAccountSwitch(input)).toEqual({
    next: { id: 'fable-spent', quotaKnown: false },
    skipped: [{ id: 'default-copy', reason: 'same-login' }]
  })
  expect(previewManagedAccountSwitch({ ...input, modelWindow: 'fableWeekly' })).toEqual({
    next: { id: 'backup', quotaKnown: false },
    skipped: [
      { id: 'default-copy', reason: 'same-login' },
      { id: 'fable-spent', reason: 'spent' }
    ]
  })
})
