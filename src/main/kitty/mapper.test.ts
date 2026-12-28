import { expect, it } from 'vitest'
import { mapKittyToOrca } from './mapper'

it('converts Kitty font size and averaged padding on Linux and preserves points on macOS', () => {
  const options = new Map([
    ['font_size', '12.375'],
    ['window_padding_width', '3 4.5 6 7.5']
  ])
  const config = { options, unsupportedKeys: [] }

  expect(mapKittyToOrca(config, false).diff).toEqual({
    terminalFontSize: 16.5,
    terminalPaddingX: 8,
    terminalPaddingY: 6
  })
  expect(mapKittyToOrca(config, true).diff).toEqual({
    terminalFontSize: 12.375,
    terminalPaddingX: 6,
    terminalPaddingY: 4.5
  })
})

it('rejects an oversized Kitty font and the entire padding option if one axis exceeds the pixel limit', () => {
  const options = new Map([
    ['font_size', '80'],
    ['window_padding_width', '400 6']
  ])

  expect(mapKittyToOrca({ options, unsupportedKeys: [] }, false)).toEqual({
    diff: {},
    unsupportedKeys: ['font_size', 'window_padding_width']
  })
})
