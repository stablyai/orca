import { afterEach, describe, expect, it, vi } from 'vitest'
import AsyncStorage from '@react-native-async-storage/async-storage'
import {
  encodeTerminalAccessoryInputForModes,
  encodeTerminalKeyForModes
} from './terminal-key-mode-encoding'
import { createTerminalKeyChordInput } from './terminal-key-chord-input'
import { loadCustomKeys, type CustomKey } from './terminal-custom-keys'
import { createTerminalLiveCustomKeyInput } from '../live-input/terminal-live-accessory-input'
import { terminalLiveAccessoryInputEndsLine } from '../live-input/terminal-live-text-commit'
import type { TerminalModes } from '../webview/terminal-webview-contract'

vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } = await import('../../test-support/in-memory-async-storage')
  return { default: createInMemoryAsyncStorage() }
})

const CUSTOM_KEYS_STORAGE_KEY = 'orca:custom-accessory-keys'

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

afterEach(async () => {
  await AsyncStorage.removeItem(CUSTOM_KEYS_STORAGE_KEY)
})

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

  it('keeps custom text shortcuts verbatim across terminal modes and does not treat modified-Enter bytes as line ends', () => {
    const textKey: CustomKey = {
      id: 'text-seq',
      label: 'Seq',
      bytes: '\x1b[13;6u',
      enter: false,
      kind: 'text'
    }
    const textKeyWithEnter: CustomKey = {
      id: 'text-seq-enter',
      label: 'Seq+Enter',
      bytes: '\x1b[13;6u\r',
      enter: false,
      kind: 'text'
    }
    const textCursorKey: CustomKey = {
      id: 'text-cursor',
      label: 'Up seq',
      bytes: '\x1b[A',
      enter: false,
      kind: 'text'
    }
    const comboKey: CustomKey = {
      id: 'combo-ctrl-shift-enter',
      label: 'Ctrl+Shift+Enter',
      bytes: '\x1b[13;6u',
      enter: false,
      kind: 'combo'
    }
    const legacyComboKey: CustomKey = {
      id: 'legacy-combo',
      label: 'Ctrl+Shift+Enter',
      bytes: '\x1b[13;6u',
      enter: false
    }

    const modifyOtherKeys = { ...MODES, modifyOtherKeys: 2 }
    const decckm = { ...MODES, applicationCursorKeysMode: true }

    const textInput = createTerminalLiveCustomKeyInput(textKey)
    expect(encodeTerminalAccessoryInputForModes(textInput, MODES, 'linux').bytes).toBe('\x1b[13;6u')
    expect(encodeTerminalAccessoryInputForModes(textInput, modifyOtherKeys, 'linux').bytes).toBe(
      '\x1b[13;6u'
    )
    expect(
      terminalLiveAccessoryInputEndsLine(textInput.bytes, { verbatim: textInput.verbatim })
    ).toBe(false)

    const textWithEnterInput = createTerminalLiveCustomKeyInput(textKeyWithEnter)
    expect(encodeTerminalAccessoryInputForModes(textWithEnterInput, MODES, 'linux').bytes).toBe(
      '\x1b[13;6u\r'
    )
    expect(
      terminalLiveAccessoryInputEndsLine(textWithEnterInput.bytes, {
        verbatim: textWithEnterInput.verbatim
      })
    ).toBe(true)

    const textCursorInput = createTerminalLiveCustomKeyInput(textCursorKey)
    expect(encodeTerminalAccessoryInputForModes(textCursorInput, decckm, 'linux').bytes).toBe(
      '\x1b[A'
    )

    for (const key of [comboKey, legacyComboKey]) {
      const comboInput = createTerminalLiveCustomKeyInput(key)
      const encodedModify = encodeTerminalAccessoryInputForModes(
        comboInput,
        modifyOtherKeys,
        'linux'
      )
      const encodedLegacy = encodeTerminalAccessoryInputForModes(comboInput, MODES, 'linux')
      expect(encodedModify.bytes).toBe('\x1b[27;6;13~')
      expect(encodedLegacy.bytes).toBe('\r')
      expect(
        terminalLiveAccessoryInputEndsLine(encodedModify.bytes, {
          verbatim: encodedModify.verbatim
        })
      ).toBe(true)
    }
  })
})

describe('loadCustomKeys', () => {
  it('leaves saved text shortcuts and unknown future kinds intact while upgrading legacy modified-Enter combos', async () => {
    const stored = [
      { id: 'text-1', label: 'Ctrl+Alt+Enter', bytes: '\x1b\r', enter: false, kind: 'text' },
      { id: 'text-2', label: 'Ctrl+Enter', bytes: '\r', enter: false, kind: 'text' },
      { id: 'legacy-combo', label: 'Ctrl+Alt+Enter', bytes: '\x1b\r', enter: false },
      { id: 'explicit-combo', label: 'Ctrl+Shift+Enter', bytes: '\r', enter: false, kind: 'combo' },
      { id: 'future-kind', label: 'Snippet', bytes: 'echo ok', enter: false, kind: 'snippet' }
    ]
    await AsyncStorage.setItem(CUSTOM_KEYS_STORAGE_KEY, JSON.stringify(stored))

    const loaded = await loadCustomKeys()
    expect(loaded).toEqual([
      { id: 'text-1', label: 'Ctrl+Alt+Enter', bytes: '\x1b\r', enter: false, kind: 'text' },
      { id: 'text-2', label: 'Ctrl+Enter', bytes: '\r', enter: false, kind: 'text' },
      { id: 'legacy-combo', label: 'Ctrl+Alt+Enter', bytes: '\x1b[13;7u', enter: false },
      {
        id: 'explicit-combo',
        label: 'Ctrl+Shift+Enter',
        bytes: '\x1b[13;6u',
        enter: false,
        kind: 'combo'
      },
      { id: 'future-kind', label: 'Snippet', bytes: 'echo ok', enter: false, kind: 'snippet' }
    ])
  })
})
