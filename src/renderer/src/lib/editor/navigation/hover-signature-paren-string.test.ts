import { describe, expect, it } from 'vitest'
import { extractDeclarationSnippet } from './symbol-hover-resolver'

describe('hover signature extraction ignores parentheses inside string literals', () => {
  it('stops at the body when a default string contains an unmatched opening paren', () => {
    const source = [
      'export function normalize(prefix = "(") {',
      '  return prefix.trim()',
      '}'
    ].join('\n')
    expect(extractDeclarationSnippet(source, 1)?.signature).toBe(
      'export function normalize(prefix = "(")'
    )
  })

  it('keeps a multiline signature bounded when defaults contain closing parens', () => {
    const source = [
      'function format(',
      '  suffix = ") "',
      ') {',
      '  return suffix.trim()',
      '}'
    ].join('\n')
    expect(extractDeclarationSnippet(source, 1)?.signature).toBe(
      ['function format(', '  suffix = ") "', ')'].join('\n')
    )
  })
})
