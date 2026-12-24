import { describe, expect, it } from 'vitest'
import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import type { KeybindingOverrides } from '../../../../../../shared/keybindings/types'
import { shouldBypassXtermKeyboardEvent, type XtermBypassEvent } from './xterm-bypass-policy'

const noModifiers = {
  type: 'keydown',
  metaKey: false,
  altKey: false,
  ctrlKey: false,
  shiftKey: false
}
const pasteChords: XtermBypassEvent[] = [
  { ...noModifiers, key: 'v', code: 'KeyV', keyCode: 86, ctrlKey: true },
  { ...noModifiers, key: 'V', code: 'KeyV', keyCode: 86, ctrlKey: true, shiftKey: true },
  { ...noModifiers, key: 'Insert', code: 'Insert', keyCode: 45, shiftKey: true }
]

function bypasses(event: XtermBypassEvent, overrides?: KeybindingOverrides): boolean {
  return shouldBypassXtermKeyboardEvent(event, {
    isMac: false,
    hasSelection: false,
    matchesPasteBinding: (pasteEvent) =>
      keybindingMatchesAction('terminal.paste', pasteEvent, 'linux', overrides)
  })
}

describe('shouldBypassXtermKeyboardEvent on macOS', () => {
  it('bypasses xterm for Ctrl+Home and Ctrl+End so native window tiling works (#80054)', () => {
    for (const key of ['Home', 'End']) {
      const event: XtermBypassEvent = {
        ...noModifiers,
        key,
        code: key,
        keyCode: key === 'Home' ? 36 : 35,
        ctrlKey: true
      }
      expect(
        shouldBypassXtermKeyboardEvent(event, {
          isMac: true,
          hasSelection: false,
          matchesPasteBinding: () => false
        })
      ).toBe(true)
    }
  })
})

describe('shouldBypassXtermKeyboardEvent on Windows/Linux', () => {
  it('bypasses xterm for a paste chord only while terminal.paste binds it (#63107)', () => {
    for (const event of pasteChords) {
      expect(bypasses(event)).toBe(true)
      expect(bypasses(event, { 'terminal.paste': [] })).toBe(false)
    }
  })
})
