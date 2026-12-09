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

it('imports a hex color followed by a trailing comment, as kitty does', () => {
  const options = new Map(parseKittyLines('background #1e1e2e # base\ncolor1 #F00  # red\n'))
  expect(mapKittyToOrca({ options, unsupportedKeys: [] }, false)).toEqual({
    diff: { terminalColorOverrides: { background: '#1e1e2e', red: '#ff0000' } },
    unsupportedKeys: []
  })
})
