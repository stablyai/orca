import { expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { copilotAttemptedLoginChanged } from './service-result-policy'

function reading(
  login: string | undefined,
  status: ProviderRateLimits['status']
): ProviderRateLimits {
  return {
    provider: 'copilot',
    status,
    session: null,
    weekly: null,
    updatedAt: 1,
    error: status === 'ok' ? null : 'failed',
    usageMetadata: login === undefined ? { failureKind: 'network' } : { copilotLogin: login }
  }
}

it('drops a stored Copilot allowance when the failed read tried a different CLI login', () => {
  expect(
    copilotAttemptedLoginChanged(reading('account-a', 'ok'), reading('account-b', 'error'))
  ).toBe(true)
})

it('keeps the stored Copilot allowance when the failed read does not name a login', () => {
  expect(
    copilotAttemptedLoginChanged(reading('account-a', 'ok'), reading(undefined, 'error'))
  ).toBe(false)
  expect(
    copilotAttemptedLoginChanged(reading('account-a', 'ok'), reading('account-a', 'error'))
  ).toBe(false)
})
