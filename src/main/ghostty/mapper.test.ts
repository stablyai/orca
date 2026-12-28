import { describe, expect, it } from 'vitest'
import { mapGhosttyToOrca } from './mapper'
import { parseGhosttyConfig } from './parser'

describe('mapGhosttyToOrca palette reset', () => {
  it('clears earlier palette entries when a blank palette reset appears before later colors', () => {
    const parsed = parseGhosttyConfig(
      [
        'palette = 0=#111111',
        'palette = 1=#222222',
        'palette = ""',
        'palette = 0=#abcdef',
        'palette = 2=#00ff00'
      ].join('\n')
    )

    const result = mapGhosttyToOrca(parsed, true)
    expect(result.diff.terminalColorOverrides).toEqual({
      black: '#abcdef',
      green: '#00ff00'
    })
    expect(result.unsupportedKeys).toEqual([])
  })
})
