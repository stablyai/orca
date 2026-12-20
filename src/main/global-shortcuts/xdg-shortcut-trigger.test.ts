import { expect, it } from 'vitest'
import { toXdgShortcutTrigger } from './xdg-shortcut-trigger'

it('writes Orca bindings as XDG preferred triggers', () => {
  expect(toXdgShortcutTrigger('Mod+E')).toBe('CTRL+e')
  expect(toXdgShortcutTrigger('Cmd+Alt+Shift+PageUp')).toBe('ALT+SHIFT+LOGO+Prior')
  expect(toXdgShortcutTrigger('Ctrl+DoubleTap')).toBeNull()
})
