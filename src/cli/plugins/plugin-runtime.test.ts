import { describe, expect, it } from 'vitest'
import { RuntimeClientError } from '../runtime/connection/types'
import { stringFlag } from './plugin-runtime'

describe('stringFlag', () => {
  it('returns undefined when the flag is absent and trims non-blank values', () => {
    expect(stringFlag({ flags: new Map() }, 'plugin')).toBeUndefined()
    expect(stringFlag({ flags: new Map([['plugin', '  acme.dusk  ']]) }, 'plugin')).toBe(
      'acme.dusk'
    )
  })

  it('rejects valueless and blank flags instead of falling back to defaults', () => {
    const invalidCases: readonly [string, string | boolean][] = [
      ['plugin', true],
      ['plugin', ''],
      ['plugin', '   '],
      ['dir', true],
      ['dir', ''],
      ['approve', true],
      ['approve', '   ']
    ]
    for (const [name, value] of invalidCases) {
      let caught: unknown
      try {
        stringFlag({ flags: new Map([[name, value]]) }, name)
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(RuntimeClientError)
      expect(caught).toMatchObject({
        code: 'invalid_argument',
        message: `Missing value for --${name}`
      })
    }
  })
})
