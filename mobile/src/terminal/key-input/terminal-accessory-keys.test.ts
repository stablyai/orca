import { describe, expect, it } from 'vitest'
import { TERMINAL_CTRL_BACKSPACE_INPUT } from '../../../../src/shared/terminal/protocol/input-modes/terminal-modified-enter-encoding'
import {
  buildSavedTerminalShortcutKey,
  buildTerminalShortcutKey,
  type TerminalShortcutModifier
} from './terminal-accessory-keys'

const TWO_OR_MORE: TerminalShortcutModifier[][] = [
  ['ctrl', 'shift'],
  ['ctrl', 'alt'],
  ['shift', 'alt'],
  ['ctrl', 'shift', 'alt']
]
const CTRL_OR_MORE: TerminalShortcutModifier[][] = [['ctrl'], ...TWO_OR_MORE]
// Escape ignores Ctrl and Shift, so it sends what a plainer Escape does with any of these held.
const ESCAPE_IGNORES: TerminalShortcutModifier[][] = [['ctrl'], ['shift'], ...TWO_OR_MORE]
// Backspace ignores Shift, and prefixes what it sends with Escape for Alt.
const BACKSPACE_PLAINER: TerminalShortcutModifier[][] = [
  ['shift'],
  ['shift', 'alt'],
  ['ctrl', 'shift', 'alt']
]

describe('saved terminal shortcut', () => {
  it('keeps plain Tab and Shift+Tab, and refuses the Tab combinations that send a plainer Tab', () => {
    expect(buildSavedTerminalShortcutKey({ key: 'tab', modifiers: [] })).toMatchObject({
      label: 'Tab',
      bytes: '\t'
    })
    expect(buildSavedTerminalShortcutKey({ key: 'tab', modifiers: ['shift'] })?.bytes).toBe(
      '\x1b[Z'
    )
    expect(buildSavedTerminalShortcutKey({ key: 'tab', modifiers: ['alt'] })?.label).toBe('Alt+Tab')
    for (const modifiers of CTRL_OR_MORE) {
      expect(buildSavedTerminalShortcutKey({ key: 'tab', modifiers })).toBeNull()
    }
  })

  it('keeps Enter with one modifier, and refuses Enter with more, which sends what Enter does', () => {
    expect(buildSavedTerminalShortcutKey({ key: 'enter', modifiers: [] })?.bytes).toBe('\r')
    expect(buildSavedTerminalShortcutKey({ key: 'enter', modifiers: ['shift'] })?.bytes).toBe(
      '\x1b[13;2u'
    )
    expect(buildSavedTerminalShortcutKey({ key: 'enter', modifiers: ['ctrl'] })?.bytes).toBe(
      '\x1b[13;5u'
    )
    expect(buildSavedTerminalShortcutKey({ key: 'enter', modifiers: ['alt'] })?.bytes).toBe(
      '\x1b[13;3u'
    )
    for (const modifiers of TWO_OR_MORE) {
      expect(buildSavedTerminalShortcutKey({ key: 'enter', modifiers })).toBeNull()
    }
  })

  it('keeps Escape, Alt+Escape, Backspace and Ctrl+Backspace, and refuses the combinations a plainer one sends', () => {
    expect(buildSavedTerminalShortcutKey({ key: 'escape', modifiers: [] })?.bytes).toBe('\x1b')
    expect(buildSavedTerminalShortcutKey({ key: 'escape', modifiers: ['alt'] })?.bytes).toBe(
      '\x1b\x1b'
    )
    expect(buildSavedTerminalShortcutKey({ key: 'backspace', modifiers: [] })?.bytes).toBe('\x7f')
    expect(buildSavedTerminalShortcutKey({ key: 'backspace', modifiers: ['ctrl'] })?.bytes).toBe(
      TERMINAL_CTRL_BACKSPACE_INPUT
    )
    for (const modifiers of ESCAPE_IGNORES) {
      expect(buildSavedTerminalShortcutKey({ key: 'escape', modifiers })).toBeNull()
    }
    for (const modifiers of BACKSPACE_PLAINER) {
      expect(buildSavedTerminalShortcutKey({ key: 'backspace', modifiers })).toBeNull()
    }
    // Where Shift does change the bytes, the combination is kept.
    expect(
      buildSavedTerminalShortcutKey({ key: 'backspace', modifiers: ['ctrl', 'shift'] })?.bytes
    ).toBe('\b')
  })

  it('refuses a letter with Ctrl and Shift, which sends what the letter with Ctrl does', () => {
    expect(buildSavedTerminalShortcutKey({ key: 'a', modifiers: ['ctrl'] })?.bytes).toBe('\x01')
    expect(buildSavedTerminalShortcutKey({ key: 'a', modifiers: ['ctrl', 'shift'] })).toBeNull()
    // Held modifiers that do change the bytes are kept.
    expect(
      buildSavedTerminalShortcutKey({ key: 'arrowUp', modifiers: ['ctrl', 'shift'] })?.bytes
    ).toBe('\x1b[1;6A')
  })

  it('still encodes a chord typed on a keyboard as a terminal without negotiated modes does', () => {
    expect(buildTerminalShortcutKey({ key: 'tab', modifiers: ['ctrl'] })?.bytes).toBe('\t')
    expect(buildTerminalShortcutKey({ key: 'enter', modifiers: ['ctrl', 'shift'] })?.bytes).toBe(
      '\r'
    )
  })
})
