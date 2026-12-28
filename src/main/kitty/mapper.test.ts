import { describe, expect, it } from 'vitest'
import { mapKittyToOrca } from './mapper'
import { parseKittyLines } from './parser'

describe('mapKittyToOrca', () => {
  it('parses hex colors followed by tab- or space-separated inline comments', () => {
    const content = [
      'background #1e1e2e\t# base',
      'foreground #cdd6f4 # text',
      'color1\t#f38ba8\t# red'
    ].join('\n')
    const options = new Map(parseKittyLines(content))
    const mapped = mapKittyToOrca({ options, unsupportedKeys: [] }, true)

    expect(mapped).toEqual({
      diff: {
        terminalColorOverrides: {
          background: '#1e1e2e',
          foreground: '#cdd6f4',
          red: '#f38ba8'
        }
      },
      unsupportedKeys: []
    })
  })
})
