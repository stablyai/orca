import { expect, it } from 'vitest'
import { mapKittyToOrca } from './mapper'
import { parseKittyLines } from './parser'

it('reads numbers written without a leading zero, as kitty does', () => {
  const options = new Map(parseKittyLines('background_opacity .9\nfont_size 12.\n'))
  expect(mapKittyToOrca({ options, unsupportedKeys: [] }, false)).toEqual({
    diff: { terminalBackgroundOpacity: 0.9, terminalFontSize: 12 },
    unsupportedKeys: []
  })
})
