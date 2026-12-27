import { expect, it } from 'vitest'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { createEmptyRateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-state-factory'
import { isOwnerNotSetUpPlaceholder, resolveOwnerUsageRateLimits } from './owner-usage-rate-limits'

const loading = (provider: ProviderRateLimits['provider']): ProviderRateLimits => ({
  provider,
  session: null,
  weekly: null,
  updatedAt: 1,
  error: null,
  status: 'fetching'
})

const signedOut = (provider: ProviderRateLimits['provider']): ProviderRateLimits => ({
  ...loading(provider),
  status: 'unavailable',
  usageMetadata: { failureKind: 'missing-credentials' }
})

it('does not offer an agent a machine lacks once that machine goes offline', () => {
  const local = createEmptyRateLimitState({
    antigravity: { ...loading('antigravity'), status: 'error', error: 'offline here' }
  })
  const offline = (antigravity: ProviderRateLimits, accounts: AntigravityAccountUsage[] = []) =>
    resolveOwnerUsageRateLimits(local, {
      kind: 'remote-unverifiable',
      ownerLabel: 'build-server',
      reason: 'unreachable',
      lastKnown: createEmptyRateLimitState({
        claude: loading('claude'),
        antigravity,
        antigravityAccounts: accounts
      })
    })
  const saved = { accountId: 'saved', email: null, active: true, rateLimits: null }

  const lacking = offline(signedOut('antigravity')).antigravity
  expect(lacking && isOwnerNotSetUpPlaceholder(lacking)).toBe(true)
  expect(offline(loading('antigravity')).antigravity).toBeNull()
  expect(offline(loading('antigravity'), [saved]).antigravity?.status).toBe('error')
  expect(offline(loading('antigravity')).claude?.status).toBe('error')
})
