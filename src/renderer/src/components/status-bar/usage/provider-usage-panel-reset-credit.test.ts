import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatResetCreditExpiry } from './provider-usage-labels'

const NOW = 1_765_000_000_000

describe('formatResetCreditExpiry', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('describes a future expiry', () => {
    expect(formatResetCreditExpiry(NOW + 2 * 60 * 60_000 + 30_000, 1)).toBe('Expires in 2h')
  })

  it.each([null, undefined, 0])('reports no expiry for %s', (expiresAt) => {
    expect(formatResetCreditExpiry(expiresAt, 1)).toBeNull()
  })

  it.each([Number.NaN, Infinity, -Infinity, 8.64e15 + 1])(
    'reports no expiry for the unrepresentable time %s',
    (expiresAt) => {
      expect(formatResetCreditExpiry(expiresAt, 2)).toBeNull()
    }
  )
})
