import { expect, it } from 'vitest'
import { mapGhosttyToOrca } from './mapper'
import { parseGhosttyConfig } from './parser'

it('reads the 1, t, T, 0, f and F boolean spellings Ghostty accepts', () => {
  const parsed = parseGhosttyConfig(
    'mouse-hide-while-typing = 1\ncursor-style-blink = f\nfocus-follows-mouse = T\n'
  )
  expect(mapGhosttyToOrca(parsed)).toEqual({
    diff: {
      terminalMouseHideWhileTyping: true,
      terminalCursorBlink: false,
      terminalFocusFollowsMouse: true
    },
    unsupportedKeys: []
  })
})

it('reads Ghostty boolean spellings for background-blur without a radius warning', () => {
  for (const [value, windowMaterial] of [
    ['t', 'blur'],
    ['1', 'blur'],
    ['F', 'translucent']
  ]) {
    const parsed = parseGhosttyConfig(`background-blur = ${value}\n`)
    expect(mapGhosttyToOrca(parsed)).toEqual({
      diff: { windowMaterial },
      unsupportedKeys: []
    })
  }
})

it('still reports a boolean spelling Ghostty rejects', () => {
  const parsed = parseGhosttyConfig('mouse-hide-while-typing = yes\n')
  expect(mapGhosttyToOrca(parsed).unsupportedKeys).toEqual(['mouse-hide-while-typing'])
})

it('reads a bare boolean key as true and ignores a bare non-boolean key, as Ghostty does', () => {
  const parsed = parseGhosttyConfig(
    [
      'mouse-hide-while-typing',
      'focus-follows-mouse',
      'cursor-style-blink',
      'cursor-style-blink = false',
      'background-blur-radius',
      'font-family',
      'macos-option-as-alt'
    ].join('\n')
  )
  expect(mapGhosttyToOrca(parsed, true)).toEqual({
    diff: {
      terminalMouseHideWhileTyping: true,
      terminalFocusFollowsMouse: true,
      terminalCursorBlink: false,
      windowMaterial: 'blur'
    },
    unsupportedKeys: []
  })
})
