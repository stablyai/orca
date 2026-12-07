import { describe, expect, it } from 'vitest'
import { formatResetCreditExpiry } from './provider-usage-panel'

describe('formatResetCreditExpiry', () => {
  it('describes a future expiry', () => {
    expect(formatResetCreditExpiry(Date.now() + 2 * 60 * 60_000 + 30_000, 1)).toBe('Expires in 2h')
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
