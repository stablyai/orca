import { expect, it } from 'vitest'
import { mapKittyToOrca } from './mapper'
import { parseKittyLines, type KittyConfig } from './parser'

function kittyConfig(content: string): KittyConfig {
  return { options: new Map(parseKittyLines(content)), unsupportedKeys: [] }
}

it('converts and rounds Kitty font size and averaged padding on Linux', () => {
  const config = kittyConfig('font_size 14\nwindow_padding_width 3 4.5 5 7.5')

  expect(mapKittyToOrca(config, 'linux').diff).toEqual({
    terminalFontSize: 18.67,
    terminalPaddingX: 8,
    terminalPaddingY: 5.33
  })
})

it('preserves Kitty points on Windows and macOS', () => {
  const windows = kittyConfig('font_size 12\nwindow_padding_width 4')
  const mac = kittyConfig('font_size 12.375\nwindow_padding_width 3 4.5 6 7.5')

  expect(mapKittyToOrca(windows, 'win32').diff).toEqual({
    terminalFontSize: 12,
    terminalPaddingX: 4,
    terminalPaddingY: 4
  })
  expect(mapKittyToOrca(mac, 'darwin').diff).toEqual({
    terminalFontSize: 12.375,
    terminalPaddingX: 6,
    terminalPaddingY: 4.5
  })
})

it('rejects an oversized Kitty font and the entire padding option if one axis exceeds the pixel limit', () => {
  const config = kittyConfig('font_size 80\nwindow_padding_width 400 6')

  expect(mapKittyToOrca(config, 'linux')).toEqual({
    diff: {},
    unsupportedKeys: ['font_size', 'window_padding_width']
  })
})
