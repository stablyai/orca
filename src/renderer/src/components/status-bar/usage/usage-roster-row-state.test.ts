import { expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getUsageRosterRowState } from './usage-roster-row-state'

const cursor = (over: Partial<ProviderRateLimits>): ProviderRateLimits =>
  ({
    provider: 'cursor',
    session: null,
    weekly: null,
    updatedAt: 1,
    error: 'Unable to read the Cursor login from the macOS Keychain',
    status: 'error',
    ...over
  }) as ProviderRateLimits

// Incident replay on the roster: a keychain read that didn't answer is a muted "can't check",
// neither "not signed in" nor a red failure.
it('shows an unreadable sign-in as muted unavailable, not signed out or failed', () => {
  const row = getUsageRosterRowState(
    cursor({ usageMetadata: { failureKind: 'keychain-unavailable' } }),
    false
  )
  expect(row.kind).toBe('unavailable')
  expect(row.statusLabel).toMatch(/can['’]t check sign-in/i)
})

it('keeps "not signed in" for a login that is not there', () => {
  const row = getUsageRosterRowState(
    cursor({ status: 'unavailable', usageMetadata: { failureKind: 'missing-credentials' } }),
    false
  )
  expect(row.kind).toBe('sign-in')
})
