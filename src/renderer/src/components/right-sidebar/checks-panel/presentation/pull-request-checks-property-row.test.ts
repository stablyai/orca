import { describe, expect, it } from 'vitest'
import { isChecksRowOpen } from './pull-request-checks-property-row'

describe('isChecksRowOpen', () => {
  it('is closed until the user opens it (the row never opens by itself)', () => {
    expect(isChecksRowOpen(null)).toBe(false)
    expect(isChecksRowOpen(true)).toBe(true)
    expect(isChecksRowOpen(false)).toBe(false)
  })
})
