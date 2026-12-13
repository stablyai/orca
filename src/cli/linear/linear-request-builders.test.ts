import { describe, expect, it } from 'vitest'
import { getDueDateFlag, getLinearListFilter } from './linear-request-builders'

describe('getDueDateFlag', () => {
  it('refuses a day its month does not have', () => {
    expect(() => getDueDateFlag(new Map([['due-date', '2027-02-30']]), 'due-date')).toThrow(
      'must be a real calendar date'
    )
  })
})

describe('getLinearListFilter', () => {
  it('rejects an empty filter instead of listing the assigned issues', () => {
    expect(() => getLinearListFilter(new Map([['filter', '']]))).toThrow(
      '--filter must be assigned, created, all, completed, or open'
    )
  })

  it('defaults to the assigned issues when the filter is absent', () => {
    expect(getLinearListFilter(new Map())).toBe('assigned')
  })
})
