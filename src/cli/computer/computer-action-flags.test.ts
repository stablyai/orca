import { describe, expect, it } from 'vitest'
import { getComputerClickActionFlags } from './computer-action-flags'

describe('getComputerClickActionFlags', () => {
  it('rejects a valueless --modifiers instead of clicking without modifiers', () => {
    const flags = new Map<string, string | boolean>([
      ['x', '10'],
      ['y', '20'],
      ['modifiers', true]
    ])
    expect(() => getComputerClickActionFlags(flags)).toThrow(
      '--modifiers requires a value; it was passed with none.'
    )
  })

  it('rejects an empty --mouse-button instead of defaulting to a left click', () => {
    const flags = new Map<string, string | boolean>([
      ['x', '10'],
      ['y', '20'],
      ['mouse-button', '']
    ])
    expect(() => getComputerClickActionFlags(flags)).toThrow(
      'Unsupported --mouse-button; expected left, right, or middle'
    )
  })
})
