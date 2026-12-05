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
})
