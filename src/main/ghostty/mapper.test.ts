import { expect, it } from 'vitest'
import { mapGhosttyToOrca } from './mapper'
import { parseGhosttyConfig } from './parser'

it('converts and rounds Ghostty font size and averaged padding on Linux', () => {
  const config = parseGhosttyConfig(`
    font-size = 14
    window-padding-x = 3, 5
    window-padding-y = 9
  `)

  expect(mapGhosttyToOrca(config, 'linux').diff).toEqual({
    terminalFontSize: 18.67,
    terminalPaddingX: 5.33,
    terminalPaddingY: 12
  })
})

it('preserves Ghostty points on Windows and macOS', () => {
  const windows = parseGhosttyConfig('font-size = 12\nwindow-padding-x = 4')
  const mac = parseGhosttyConfig('font-size = 12.375\nwindow-padding-y = 3, 6')

  expect(mapGhosttyToOrca(windows, 'win32').diff).toEqual({
    terminalFontSize: 12,
    terminalPaddingX: 4
  })
  expect(mapGhosttyToOrca(mac, 'darwin').diff).toEqual({
    terminalFontSize: 12.375,
    terminalPaddingY: 4.5
  })
})

it('rejects only the Ghostty fields that exceed the pixel limits after conversion', () => {
  const config = parseGhosttyConfig(`
    font-size = 80
    window-padding-x = 400
    window-padding-y = 384
  `)

  expect(mapGhosttyToOrca(config, 'linux')).toEqual({
    diff: { terminalPaddingY: 512 },
    unsupportedKeys: ['font-size', 'window-padding-x']
  })
})
