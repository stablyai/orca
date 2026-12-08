import { expect, it } from 'vitest'
import { mapGhosttyToOrca } from './mapper'
import { parseGhosttyConfig } from './parser'

it('resets background opacity when an empty assignment follows a number', () => {
  const config = parseGhosttyConfig('background-opacity = 0.65\nbackground-opacity =')

  expect(mapGhosttyToOrca(config)).toEqual({
    diff: { terminalBackgroundOpacity: 1 },
    unsupportedKeys: []
  })
})
