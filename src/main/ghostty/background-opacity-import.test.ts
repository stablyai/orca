import { expect, it } from 'vitest'
import { mapGhosttyToOrca } from './mapper'
import { parseGhosttyConfig } from './parser'

it.each([
  {
    name: 'an empty assignment after a number',
    config: 'background-opacity = 0.65\nbackground-opacity =   ',
    opacity: 1,
    unsupportedKeys: []
  },
  { name: 'an omitted key', config: '', opacity: undefined, unsupportedKeys: [] },
  { name: 'zero', config: 'background-opacity = 0', opacity: 0, unsupportedKeys: [] },
  { name: 'a fraction', config: 'background-opacity = 0.42', opacity: 0.42, unsupportedKeys: [] },
  {
    name: 'an invalid value',
    config: 'background-opacity = invalid',
    opacity: undefined,
    unsupportedKeys: ['background-opacity']
  },
  {
    name: 'quoted whitespace',
    config: 'background-opacity = " "',
    opacity: undefined,
    unsupportedKeys: ['background-opacity']
  }
])('imports background opacity with $name', ({ config, opacity, unsupportedKeys }) => {
  const diff = opacity === undefined ? {} : { terminalBackgroundOpacity: opacity }
  expect(mapGhosttyToOrca(parseGhosttyConfig(config))).toEqual({ diff, unsupportedKeys })
})
