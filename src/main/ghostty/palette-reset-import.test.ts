import { expect, it } from 'vitest'
import { mapGhosttyToOrca } from './mapper'
import { parseGhosttyConfig } from './parser'

const defaultPalette = {
  black: '#1d1f21',
  red: '#cc6666',
  green: '#b5bd68',
  yellow: '#f0c674',
  blue: '#81a2be',
  magenta: '#b294bb',
  cyan: '#8abeb7',
  white: '#c5c8c6',
  brightBlack: '#666666',
  brightRed: '#d54e53',
  brightGreen: '#b9ca4a',
  brightYellow: '#e7c547',
  brightBlue: '#7aa6da',
  brightMagenta: '#c397d8',
  brightCyan: '#70c0b1',
  brightWhite: '#eaeaea'
}

it('imports a final empty palette assignment as Ghostty defaults', () => {
  const parsed = parseGhosttyConfig('palette = 1=#112233\npalette =\n')

  expect(mapGhosttyToOrca(parsed)).toEqual({
    diff: { terminalColorOverrides: defaultPalette },
    unsupportedKeys: []
  })
})

it('applies colors after a palette reset without keeping earlier colors', () => {
  const parsed = parseGhosttyConfig(
    'background = #010203\npalette = 1=#112233\npalette = ""\npalette = 2=#abcdef\n'
  )

  expect(mapGhosttyToOrca(parsed)).toEqual({
    diff: {
      terminalColorOverrides: {
        background: '#010203',
        ...defaultPalette,
        green: '#abcdef'
      }
    },
    unsupportedKeys: []
  })
})
