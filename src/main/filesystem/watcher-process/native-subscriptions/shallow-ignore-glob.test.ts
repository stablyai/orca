import { describe, expect, it } from 'vitest'
import { globIgnoreToRegExp } from './shallow-ignore-glob'

describe('globIgnoreToRegExp character classes', () => {
  it.skipIf(process.platform === 'win32')(
    'escapes backslashes inside bracket character classes on POSIX without throwing SyntaxError',
    () => {
      const classWithBackslash = globIgnoreToRegExp('[a\\]')
      expect(classWithBackslash.test('a')).toBe(true)
      expect(classWithBackslash.test('\\')).toBe(true)
      expect(classWithBackslash.test('b')).toBe(false)

      const literalD = globIgnoreToRegExp('[\\d]')
      expect(literalD.test('d')).toBe(true)
      expect(literalD.test('\\')).toBe(true)
      expect(literalD.test('5')).toBe(false)
    }
  )

  it('compiles bracket character classes cleanly on every platform', () => {
    const pattern = globIgnoreToRegExp('[a\\]')
    expect(pattern.test('a')).toBe(true)
    expect(pattern.test('b')).toBe(false)
  })
})
