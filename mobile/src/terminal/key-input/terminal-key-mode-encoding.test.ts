import { describe, expect, it } from 'vitest'
import { encodeTerminalKeyForModes } from './terminal-key-mode-encoding'
import { createTerminalKeyChordInput } from './terminal-key-chord-input'
import { terminalLiveAccessoryInputEndsLine } from '../live-input/terminal-live-text-commit'
import type { TerminalModes } from '../webview/terminal-webview-contract'

const MODES: TerminalModes = {
  bracketedPasteMode: false,
  altScreen: false,
  mouseTrackingMode: 'none',
  sgrMouseMode: false,
  sgrMousePixelsMode: false,
  applicationCursorKeysMode: false,
  kittyKeyboardFlags: 0,
  modifyOtherKeys: 0
}

describe('encodeTerminalKeyForModes', () => {
  it('sends unmodified cursor keys as SS3 while DECCKM is set', () => {
    const decckm = { ...MODES, applicationCursorKeysMode: true }
    expect(encodeTerminalKeyForModes('\x1b[A', decckm)).toBe('\x1bOA')
    expect(encodeTerminalKeyForModes('\x1b[H', decckm)).toBe('\x1bOH')
    expect(encodeTerminalKeyForModes('\x1b[1;5A', decckm)).toBe('\x1b[1;5A')
    expect(encodeTerminalKeyForModes('\x1b[A', MODES)).toBe('\x1b[A')
    expect(encodeTerminalKeyForModes('\x1b[A', { ...decckm, kittyKeyboardFlags: 1 })).toBe('\x1b[A')
  })

  it('sends Alt+Enter as CSI 13;3u with Kitty flags and CSI 27;3;13~ under modifyOtherKeys, like desktop', () => {
    const altEnter = createTerminalKeyChordInput({
      key: 'enter',
      ctrl: false,
      alt: true,
      shift: false
    })!.bytes
    const modifyOtherKeys = { ...MODES, modifyOtherKeys: 2 }
    const encoded = encodeTerminalKeyForModes(altEnter, modifyOtherKeys)
    expect(encoded).toBe('\x1b[27;3;13~')
    // The live field must still treat the re-encoded key as a line end.
    expect(terminalLiveAccessoryInputEndsLine(encoded)).toBe(true)
    expect(encodeTerminalKeyForModes(altEnter, MODES)).toBe('\x1b\r')
    expect(encodeTerminalKeyForModes(altEnter, undefined)).toBe('\x1b\r')
    const kittyModes = { ...modifyOtherKeys, kittyKeyboardFlags: 1 }
    const kitty = encodeTerminalKeyForModes(altEnter, kittyModes)
    expect(kitty).toBe('\x1b[13;3u')
    expect(terminalLiveAccessoryInputEndsLine(kitty)).toBe(true)
    // The live-input path encodes twice; a second pass must not change the bytes.
    expect(encodeTerminalKeyForModes(encoded, modifyOtherKeys)).toBe(encoded)
    expect(encodeTerminalKeyForModes(kitty, kittyModes)).toBe(kitty)
  })

  it('sends Ctrl+Enter as CSI-u unless the pane may be an unnegotiated ConPTY', () => {
    const ctrlEnter = createTerminalKeyChordInput({
      key: 'enter',
      ctrl: true,
      alt: false,
      shift: false
    })!.bytes
    expect(encodeTerminalKeyForModes(ctrlEnter, MODES, 'linux')).toBe('\x1b[13;5u')
    expect(encodeTerminalKeyForModes(ctrlEnter, MODES, 'win32')).toBe('\r')
    expect(encodeTerminalKeyForModes(ctrlEnter, MODES, undefined)).toBe('\r')
    expect(encodeTerminalKeyForModes(ctrlEnter, { ...MODES, kittyKeyboardFlags: 1 }, 'win32')).toBe(
      '\x1b[13;5u'
    )
  })

  it('preserves multi-modifier Enter chords in Kitty and modifyOtherKeys panes and falls back in legacy mode', () => {
    const cases = [
      { ctrl: false, alt: true, shift: true, modifier: 4, legacy: '\x1b\r' },
      { ctrl: true, alt: false, shift: true, modifier: 6, legacy: '\r' },
      { ctrl: true, alt: true, shift: false, modifier: 7, legacy: '\x1b\r' },
      { ctrl: true, alt: true, shift: true, modifier: 8, legacy: '\x1b\r' }
    ]
    const modifyOtherKeys = { ...MODES, modifyOtherKeys: 2 }
    const kittyModes = { ...modifyOtherKeys, kittyKeyboardFlags: 1 }

    for (const entry of cases) {
      const chord = createTerminalKeyChordInput({
        key: 'enter',
        ctrl: entry.ctrl,
        alt: entry.alt,
        shift: entry.shift
      })!.bytes
      const expectedKitty = `\x1b[13;${entry.modifier}u`
      const expectedModifyOtherKeys = `\x1b[27;${entry.modifier};13~`

      expect(chord).toBe(expectedKitty)
      expect(encodeTerminalKeyForModes(chord, kittyModes, 'win32')).toBe(expectedKitty)
      expect(encodeTerminalKeyForModes(expectedKitty, kittyModes, 'win32')).toBe(expectedKitty)
      expect(terminalLiveAccessoryInputEndsLine(expectedKitty)).toBe(true)

      expect(encodeTerminalKeyForModes(chord, modifyOtherKeys, 'linux')).toBe(
        expectedModifyOtherKeys
      )
      expect(encodeTerminalKeyForModes(expectedModifyOtherKeys, modifyOtherKeys, 'linux')).toBe(
        expectedModifyOtherKeys
      )
      expect(terminalLiveAccessoryInputEndsLine(expectedModifyOtherKeys)).toBe(true)

      expect(encodeTerminalKeyForModes(chord, MODES, 'linux')).toBe(entry.legacy)
      expect(encodeTerminalKeyForModes(chord, MODES, 'win32')).toBe(entry.legacy)
      expect(encodeTerminalKeyForModes(chord, undefined)).toBe(entry.legacy)
      expect(terminalLiveAccessoryInputEndsLine(entry.legacy)).toBe(true)
    }
  })
})
