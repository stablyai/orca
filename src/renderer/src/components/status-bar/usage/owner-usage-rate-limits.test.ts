import { describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { createEmptyRateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-state-factory'
import { pendingFirstReadings, resolveOwnerUsageRateLimits } from './owner-usage-rate-limits'

vi.mock('@/i18n/i18n', () => ({ translate: (_key: string, fallback: string) => fallback }))

const owner = {
  kind: 'remote' as const,
  ownerLabel: 'Server',
  rateLimits: createEmptyRateLimitState()
}

function okReading(provider: ProviderRateLimits['provider']): ProviderRateLimits {
  return { provider, session: null, weekly: null, updatedAt: 9, error: null, status: 'ok' }
}

describe('remote CodeBuddy slots are not reported as missing host setup', () => {
  it('leaves a disabled CodeBuddy snapshot free of a not-configured placeholder', () => {
    const local = { ...createEmptyRateLimitState(), codebuddy: okReading('codebuddy') }
    const remote = createEmptyRateLimitState()
    // The host-disabled snapshot: settled absence with no error and no metadata.
    remote.codebuddy = {
      provider: 'codebuddy',
      session: null,
      weekly: null,
      updatedAt: 0,
      error: null,
      status: 'unavailable'
    }
    const result = resolveOwnerUsageRateLimits(local, {
      ...owner,
      rateLimits: remote
    })
    expect(result.codebuddy).toBe(remote.codebuddy)
    expect(result.codebuddy?.usageMetadata?.ownerNotSetUp).toBeUndefined()
  })

  it('keeps flagging a reasonless unavailable reading that the host really took', () => {
    const local = { ...createEmptyRateLimitState(), codebuddy: okReading('codebuddy') }
    const remote = createEmptyRateLimitState()
    remote.codebuddy = {
      provider: 'codebuddy',
      session: null,
      weekly: null,
      updatedAt: 5,
      error: 'Not signed in to CodeBuddy',
      status: 'unavailable'
    }
    const result = resolveOwnerUsageRateLimits(local, {
      ...owner,
      rateLimits: remote
    })
    expect(result.codebuddy?.usageMetadata?.ownerNotSetUp).toMatchObject({ kind: 'not-configured' })
  })
})

describe('pendingFirstReadings with a settled omitted CodeBuddy slot', () => {
  it('does not list the settled slot as pending', () => {
    const settledCodebuddy: ProviderRateLimits = {
      provider: 'codebuddy',
      session: null,
      weekly: null,
      updatedAt: 0,
      error: null,
      status: 'unavailable'
    }
    const state = {
      ...createEmptyRateLimitState(),
      claude: okReading('claude'),
      // The settled snapshot the compatibility normalization publishes for an omitted slot.
      codebuddy: settledCodebuddy
    }
    expect(pendingFirstReadings(state)).toEqual([])
  })
})
