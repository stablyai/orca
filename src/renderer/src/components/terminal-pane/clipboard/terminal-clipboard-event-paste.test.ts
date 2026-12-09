import { expect, it } from 'vitest'
import { shouldSuppressNativePaste } from './terminal-clipboard-event-paste'

const chord = {
  key: 'м',
  code: 'KeyV',
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false
}

it('suppresses a non-Latin Ctrl+V like the keybinding engine on Windows and Linux', () => {
  expect(shouldSuppressNativePaste({ ...chord, ctrlKey: true }, 'win32')).toBe(true)
  expect(shouldSuppressNativePaste({ ...chord, ctrlKey: true }, 'linux')).toBe(true)
})

it('leaves a non-Latin Cmd+V to the native paste on macOS', () => {
  expect(shouldSuppressNativePaste({ ...chord, metaKey: true }, 'darwin')).toBe(false)
})
