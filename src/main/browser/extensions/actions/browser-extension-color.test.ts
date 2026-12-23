import { expect, it } from 'vitest'
import { parseBrowserExtensionColor } from './browser-extension-color'

// Every expected value is what getBadgeBackgroundColor returns in Chrome 158 for the same input.
it.each([
  ['green', [0, 128, 0, 255]],
  ['orange', [255, 165, 0, 255]],
  ['hsl(260, 80%, 45%)', [84, 23, 207, 255]],
  ['hsl(-30, 80%, 45%)', [207, 23, 115, 255]],
  ['hsla(120,50%,50%,0)', [64, 191, 64, 0]]
])('reads the badge color %s like Chrome', (input, expected) => {
  expect(parseBrowserExtensionColor(input)).toEqual(expected)
})

it.each(['rgb(., ., .)', 'rgba(1, 2, 3, 1.2.3)', 'hsl(., 80%, 45%)', 'hsla(120, 50%, 50%, .)'])(
  'rejects %s, which has a part that is no number',
  (input) => {
    expect(parseBrowserExtensionColor(input)).toBeNull()
  }
)
