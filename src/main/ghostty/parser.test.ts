import { expect, it } from 'vitest'
import { parseGhosttyConfig } from './parser'

it('preserves literal hashes in unquoted values while ignoring whole-line comments', () => {
  const parsed = parseGhosttyConfig(
    [
      '# whole-line comment',
      '  # indented whole-line comment',
      'theme = /tmp/themes/my # dark theme',
      'font-size = 14',
      'background = #1a1b26'
    ].join('\n')
  )

  expect(parsed).toEqual({
    theme: '/tmp/themes/my # dark theme',
    'font-size': '14',
    background: '#1a1b26'
  })
})
