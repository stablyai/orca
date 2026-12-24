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

  it('sends unmodified Home and End as SS3 on macOS hosts unless Kitty protocol is active', () => {
    expect(encodeTerminalKeyForModes('\x1b[H', MODES, 'darwin')).toBe('\x1bOH')
    expect(encodeTerminalKeyForModes('\x1b[F', MODES, 'darwin')).toBe('\x1bOF')
    expect(encodeTerminalKeyForModes('\x1b[H', { ...MODES, kittyKeyboardFlags: 1 }, 'darwin')).toBe(
      '\x1b[H'
    )
    for (const platform of ['linux', 'win32', undefined] as const) {
      expect(encodeTerminalKeyForModes('\x1b[H', MODES, platform)).toBe('\x1b[H')
    }
    // A Mac desktop relaying an SSH workspace proves nothing about the SSH host.
    expect(encodeTerminalKeyForModes('\x1b[H', MODES, 'darwin', true)).toBe('\x1b[H')
    expect(encodeTerminalKeyForModes('\x1b[1;2H', MODES, 'darwin')).toBe('\x1b[1;2H')
    expect(encodeTerminalKeyForModes('\x1b[A', MODES, 'darwin')).toBe('\x1b[A')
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
})
