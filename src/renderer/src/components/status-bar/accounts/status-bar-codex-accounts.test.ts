import { describe, expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  getCodexQuotaSignature,
  shouldHideDuplicateSystemDefaultQuota
} from './status-bar-codex-accounts'

function makeLimits(overrides: Partial<ProviderRateLimits> = {}): ProviderRateLimits {
  return {
    provider: 'codex',
    status: 'ok',
    updatedAt: 1000,
    error: null,
    session: { usedPercent: 12, windowMinutes: 300, resetsAt: '2027-01-03T00:00:00.000Z' },
    weekly: { usedPercent: 45, windowMinutes: 10080, resetsAt: '2027-01-08T00:00:00.000Z' },
    ...overrides
  }
}

describe('getCodexQuotaSignature', () => {
  it('returns null for non-ok or missing readings', () => {
    expect(getCodexQuotaSignature(null)).toBeNull()
    expect(getCodexQuotaSignature(undefined)).toBeNull()
    expect(getCodexQuotaSignature(makeLimits({ status: 'fetching' }))).toBeNull()
    expect(getCodexQuotaSignature(makeLimits({ status: 'error' }))).toBeNull()
  })

  it('returns null when no window has a reset timestamp', () => {
    expect(
      getCodexQuotaSignature(
        makeLimits({
          session: { usedPercent: 0, windowMinutes: 300, resetsAt: null },
          weekly: { usedPercent: 0, windowMinutes: 10080, resetsAt: null }
        })
      )
    ).toBeNull()
  })

  it('produces identical signatures for matching quota windows', () => {
    expect(getCodexQuotaSignature(makeLimits())).toBe(
      getCodexQuotaSignature(makeLimits({ updatedAt: 2000 }))
    )
  })
})

describe('shouldHideDuplicateSystemDefaultQuota', () => {
  it('hides duplicate quota when a managed account matches System default', () => {
    const systemDefault = makeLimits({ updatedAt: 1000 })
    const managedOther = makeLimits({
      weekly: { usedPercent: 10, windowMinutes: 10080, resetsAt: '2027-01-09T00:00:00.000Z' }
    })
    const managedSame = makeLimits({ updatedAt: 2000 })

    expect(shouldHideDuplicateSystemDefaultQuota(systemDefault, [managedOther, managedSame])).toBe(
      true
    )
  })

  it('keeps System default quota when no managed account matches', () => {
    const systemDefault = makeLimits()
    const managedOther = makeLimits({
      weekly: { usedPercent: 80, windowMinutes: 10080, resetsAt: '2027-01-09T00:00:00.000Z' }
    })

    expect(shouldHideDuplicateSystemDefaultQuota(systemDefault, [managedOther])).toBe(false)
    expect(shouldHideDuplicateSystemDefaultQuota(systemDefault, [])).toBe(false)
  })

  it('does not hide System default quota when windows lack reset timestamps', () => {
    const idle = makeLimits({
      session: { usedPercent: 0, windowMinutes: 300, resetsAt: null },
      weekly: { usedPercent: 0, windowMinutes: 10080, resetsAt: null }
    })

    expect(shouldHideDuplicateSystemDefaultQuota(idle, [idle])).toBe(false)
  })
})
