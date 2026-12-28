import { expect, it } from 'vitest'
import { mapGhosttyToOrca } from './mapper'
import { parseGhosttyConfig } from './parser'

it('converts Ghostty points to CSS pixels on Linux and preserves them on macOS', () => {
  const config = parseGhosttyConfig(`
    font-size = 12.375
    window-padding-x = 3, 6
    window-padding-y = 9
  `)

  expect(mapGhosttyToOrca(config, true).diff).toEqual({
    terminalFontSize: 12.375,
    terminalPaddingX: 4.5,
    terminalPaddingY: 9
  })
  expect(mapGhosttyToOrca(config, false).diff).toEqual({
    terminalFontSize: 16.5,
    terminalPaddingX: 6,
    terminalPaddingY: 12
  })
})

it('rejects only the Ghostty fields that exceed the pixel limits after conversion', () => {
  const config = parseGhosttyConfig(`
    font-size = 80
    window-padding-x = 400
    window-padding-y = 384
  `)

  expect(mapGhosttyToOrca(config, false)).toEqual({
    diff: { terminalPaddingY: 512 },
    unsupportedKeys: ['font-size', 'window-padding-x']
  })
})
