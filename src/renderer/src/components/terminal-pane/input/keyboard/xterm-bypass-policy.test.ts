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

describe('shouldBypassXtermKeyboardEvent on Windows/Linux', () => {
  it('bypasses xterm for a paste chord only while terminal.paste binds it (#63107)', () => {
    for (const event of pasteChords) {
      expect(bypasses(event)).toBe(true)
      expect(bypasses(event, { 'terminal.paste': [] })).toBe(false)
    }
  })
})

describe('shouldBypassXtermKeyboardEvent for a handled bare function key', () => {
  it('keeps a bare or Shift function key Orca handled out of the PTY on every platform', () => {
    const f2 = { ...noModifiers, key: 'F2', code: 'F2', keyCode: 113, defaultPrevented: true }
    const enter = {
      ...noModifiers,
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      defaultPrevented: true
    }
    for (const isMac of [true, false]) {
      const bypassesOn = (event: XtermBypassEvent): boolean =>
        shouldBypassXtermKeyboardEvent(event, {
          isMac,
          hasSelection: false,
          matchesPasteBinding: () => false
        })
      expect(bypassesOn(f2)).toBe(true)
      expect(bypassesOn({ ...f2, shiftKey: true })).toBe(true)
      expect(bypassesOn({ ...f2, defaultPrevented: false })).toBe(false)
      expect(bypassesOn(enter)).toBe(false)
    }
  })
})
