import { describe, expect, it } from 'vitest'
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

  it('still encodes a chord typed on a keyboard as a terminal without negotiated modes does', () => {
    expect(buildTerminalShortcutKey({ key: 'tab', modifiers: ['ctrl'] })?.bytes).toBe('\t')
    expect(buildTerminalShortcutKey({ key: 'enter', modifiers: ['ctrl', 'shift'] })?.bytes).toBe(
      '\r'
    )
  })
})
