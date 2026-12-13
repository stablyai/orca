import { expect, it } from 'vitest'
import { mapGhosttyToOrca } from './mapper'
import { parseGhosttyConfig } from './parser'

it('imports Ghostty split opacity without hiding an inactive pane', () => {
  for (const [input, opacity] of [
    ['0', 0.15],
    ['-0.5', 0.15],
    ['0.4', 0.4],
    ['1.5', 1],
    ['', 0.7],
    ['" "', 0.7]
  ] as const) {
    expect(mapGhosttyToOrca(parseGhosttyConfig(`unfocused-split-opacity = ${input}`))).toEqual({
      diff: { terminalInactivePaneOpacity: opacity },
      unsupportedKeys: []
    })
  }

  expect(mapGhosttyToOrca(parseGhosttyConfig('unfocused-split-opacity = invalid'))).toEqual({
    diff: {},
    unsupportedKeys: ['unfocused-split-opacity']
  })
})
