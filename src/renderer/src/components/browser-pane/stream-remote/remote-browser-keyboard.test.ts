import { expect, it } from 'vitest'
import { getRemoteBrowserKeyboardShortcut } from './remote-browser-keyboard'

it('keeps Shift on Space so the remote page scrolls up instead of down', () => {
  expect(
    getRemoteBrowserKeyboardShortcut({
      key: ' ',
      code: 'Space',
      shiftKey: true,
      ctrlKey: false,
      altKey: false,
      metaKey: false
    })
  ).toBe('Shift+Space')
})
