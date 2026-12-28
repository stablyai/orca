import { describe, expect, it } from 'vitest'
import { mapKittyToOrca } from './mapper'
import { parseKittyLines } from './parser'

describe('mapKittyToOrca', () => {
  it('reads # hex colors followed by tab- or space-separated inline comments', () => {
    const config = {
      options: new Map(
        parseKittyLines(
          [
            'foreground #f8f8f2\t# text',
            'background #282a36 # canvas',
            'color0 #44475a\t\t# black',
            'color1 #ff5555'
          ].join('\n')
        )
      ),
      unsupportedKeys: []
    }

    const result = mapKittyToOrca(config, true)
    expect(result.diff.terminalColorOverrides).toEqual({
      foreground: '#f8f8f2',
      background: '#282a36',
      black: '#44475a',
      red: '#ff5555'
    })
    expect(result.unsupportedKeys).toEqual([])
  })
})
