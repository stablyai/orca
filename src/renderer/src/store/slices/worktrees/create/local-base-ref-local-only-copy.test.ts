import { describe, expect, it } from 'vitest'
import { localOnlyReason } from './local-base-ref-local-only-toast'

describe('local-only commit count copy', () => {
  it('leads with the count and picks the plural form', () => {
    expect(localOnlyReason(1, 'main')).toBe('1 commit only on local main.')
    expect(localOnlyReason(3, 'main')).toBe('3 commits only on local main.')
  })
})
