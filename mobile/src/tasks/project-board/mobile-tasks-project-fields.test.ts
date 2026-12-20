import { describe, expect, it } from 'vitest'
import { parseProjectNumberFieldValue } from './mobile-tasks-project-fields'

describe('parseProjectNumberFieldValue', () => {
  it.each(['', '   ', 'abc', 'Infinity', 'NaN'])('rejects invalid input %j as null', (raw) => {
    expect(parseProjectNumberFieldValue(raw)).toBeNull()
  })

  it.each([
    ['0', 0],
    ['1.5', 1.5],
    ['-3.25', -3.25],
    [' 42 ', 42]
  ])('parses valid input %j as %d', (raw, expected) => {
    expect(parseProjectNumberFieldValue(raw)).toBe(expected)
  })
})
