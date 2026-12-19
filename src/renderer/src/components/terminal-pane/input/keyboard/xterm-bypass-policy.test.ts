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

  it('keeps a handled bare or Shift function key out of the PTY, but not a handled bare Enter', () => {
    const f2 = { ...noModifiers, key: 'F2', code: 'F2', keyCode: 113, defaultPrevented: true }
    expect(bypasses(f2)).toBe(true)
    expect(bypasses({ ...f2, shiftKey: true })).toBe(true)
    expect(
      bypasses({ ...noModifiers, key: 'Enter', code: 'Enter', keyCode: 13, defaultPrevented: true })
    ).toBe(false)
  })
})
