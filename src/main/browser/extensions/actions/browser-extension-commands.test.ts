import { describe, expect, it } from 'vitest'
import {
  parseExtensionShortcut,
  readBrowserExtensionCommands,
  shortcutMatchesInput
} from './browser-extension-commands'

function press(input: {
  key: string
  code: string
  control?: boolean
  alt?: boolean
  shift?: boolean
}) {
  return { control: false, meta: false, alt: false, shift: false, ...input }
}

describe('shortcutMatchesInput', () => {
  it('matches the typed letter rather than its US physical position on AZERTY', () => {
    const altQ = parseExtensionShortcut('Alt+Q', 'linux')!
    expect(shortcutMatchesInput(altQ, press({ key: 'q', code: 'KeyA', alt: true }), 'linux')).toBe(
      true
    )
    expect(shortcutMatchesInput(altQ, press({ key: 'a', code: 'KeyQ', alt: true }), 'linux')).toBe(
      false
    )
    const altM = parseExtensionShortcut('Alt+M', 'win32')!
    expect(shortcutMatchesInput(altM, press({ key: ',', code: 'KeyM', alt: true }), 'win32')).toBe(
      false
    )
    const ctrlAltQ = parseExtensionShortcut('Ctrl+Alt+Q', 'win32')!
    expect(
      shortcutMatchesInput(
        ctrlAltQ,
        press({ key: '@', code: 'KeyQ', control: true, alt: true }),
        'win32'
      )
    ).toBe(true)
    expect(
      shortcutMatchesInput(
        parseExtensionShortcut('Alt+Q', 'darwin')!,
        press({ key: 'œ', code: 'KeyQ', alt: true }),
        'darwin'
      )
    ).toBe(true)
    expect(
      shortcutMatchesInput(
        parseExtensionShortcut('Alt+L', 'darwin')!,
        press({ key: '@', code: 'KeyL', alt: true }),
        'darwin'
      )
    ).toBe(true)
  })

  it('matches Comma and Period when Shift changes the character they type', () => {
    const period = parseExtensionShortcut('Ctrl+Shift+Period', 'linux')!
    const comma = parseExtensionShortcut('Ctrl+Shift+Comma', 'win32')!
    expect(
      shortcutMatchesInput(
        period,
        press({ key: '>', code: 'Period', control: true, shift: true }),
        'linux'
      )
    ).toBe(true)
    expect(
      shortcutMatchesInput(
        comma,
        press({ key: '<', code: 'Comma', control: true, shift: true }),
        'win32'
      )
    ).toBe(true)
    expect(
      shortcutMatchesInput(
        parseExtensionShortcut('Alt+Shift+Period', 'win32')!,
        press({ key: '>', code: 'Period', alt: true, shift: true }),
        'win32'
      )
    ).toBe(true)
  })

  it('matches Comma and Period when Option changes the character they type on macOS', () => {
    const period = parseExtensionShortcut('Alt+Period', 'darwin')!
    const comma = parseExtensionShortcut('Alt+Comma', 'darwin')!
    const shiftedComma = parseExtensionShortcut('Alt+Shift+Comma', 'darwin')!
    expect(
      shortcutMatchesInput(period, press({ key: '≥', code: 'Period', alt: true }), 'darwin')
    ).toBe(true)
    expect(
      shortcutMatchesInput(comma, press({ key: '≤', code: 'Comma', alt: true }), 'darwin')
    ).toBe(true)
    expect(
      shortcutMatchesInput(
        shiftedComma,
        press({ key: '¯', code: 'Comma', alt: true, shift: true }),
        'darwin'
      )
    ).toBe(true)
  })
})

describe('readBrowserExtensionCommands', () => {
  it('reads a suggested_key written as one string as the default for every platform', () => {
    const manifest = {
      commands: { 'toggle-reader': { suggested_key: 'Ctrl+Shift+Y', description: 'Toggle' } }
    }
    expect(readBrowserExtensionCommands(manifest, 'linux')[0].shortcut).toBe('Ctrl+Shift+Y')
    expect(readBrowserExtensionCommands(manifest, 'darwin')[0].shortcut).toBe('⇧⌘Y')
  })

  it('reads Option as Alt in a mac suggested_key, as Chrome does', () => {
    const manifest = {
      commands: {
        toggle: {
          suggested_key: { default: 'Alt+Shift+K', mac: 'Option+Shift+K' },
          description: 'Toggle'
        }
      }
    }
    expect(readBrowserExtensionCommands(manifest, 'darwin')[0].shortcut).toBe('⌥⇧K')
    expect(readBrowserExtensionCommands(manifest, 'win32')[0].shortcut).toBe('Alt+Shift+K')
    expect(parseExtensionShortcut('Option+Shift+K', 'linux')).toBeNull()
  })

  it('skips reserved commands other than the action ones, like Firefox _execute_sidebar_action', () => {
    const manifest = {
      commands: {
        _execute_sidebar_action: { suggested_key: 'Ctrl+Shift+Y' },
        _execute_action: { suggested_key: 'Ctrl+Shift+U' },
        toggle: { suggested_key: 'Ctrl+Shift+K', description: 'Toggle' },
        third: { suggested_key: 'Ctrl+Shift+3' },
        fourth: { suggested_key: 'Ctrl+Shift+4' }
      }
    }
    const commands = readBrowserExtensionCommands(manifest, 'linux')
    expect(commands.map((command) => command.name)).toEqual([
      '_execute_action',
      'toggle',
      'third',
      'fourth'
    ])
    expect(commands[3].shortcut).toBe('Ctrl+Shift+4')
  })

  it('leaves the action command without a description, as Chrome does', () => {
    const manifest = {
      commands: {
        _execute_action: { suggested_key: 'Ctrl+Shift+U', description: 'Open the popup' }
      }
    }
    expect(readBrowserExtensionCommands(manifest, 'linux')[0].description).toBe('')
  })
})
