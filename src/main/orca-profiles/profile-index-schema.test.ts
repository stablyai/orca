import { describe, expect, it } from 'vitest'
import { sanitizeProfileName } from './profile-index-schema'

describe('sanitizeProfileName', () => {
  it('caps at 80 units without splitting a surrogate pair', () => {
    const name = sanitizeProfileName(`${'a'.repeat(79)}😀`)

    expect(name).toBe('a'.repeat(79))
  })

  it('keeps ordinary names and falls back when empty', () => {
    expect(sanitizeProfileName('  Work  ')).toBe('Work')
    expect(sanitizeProfileName('')).toBe('New Profile')
    expect(sanitizeProfileName(undefined)).toBe('New Profile')
  })
})
