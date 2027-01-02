// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import * as shortcutPlatform from './shortcut-platform'
import { textFieldClaimsActionKey } from './text-field-shortcut-policy'

const CTRL_SHIFT_2 = { key: '@', code: 'Digit2', ctrlKey: true, shiftKey: true }

describe('plugin chords in text fields', () => {
  it.each([
    ['darwin', { key: 'v', code: 'KeyV', metaKey: true }],
    ['darwin', { key: '€', code: 'Digit2', altKey: true }],
    ['win32', { key: 'z', code: 'KeyZ', ctrlKey: true }],
    ['win32', { key: '@', code: 'KeyQ', ctrlKey: true, altKey: true, altGraph: true }],
    ['linux', { key: 'ArrowLeft', code: 'ArrowLeft', ctrlKey: true }],
    ['linux', { ...CTRL_SHIFT_2, isComposing: true }]
  ] as const)('never takes typing or editing from an input on %s: %o', (platform, editingKey) => {
    vi.spyOn(shortcutPlatform, 'getShortcutPlatform').mockReturnValue(platform)
    const target = document.createElement('input')

    expect(textFieldClaimsActionKey({ target, ...CTRL_SHIFT_2 })).toBe(false)
    expect(textFieldClaimsActionKey({ target, ...editingKey })).toBe(true)
  })

  it('leaves the save chord with a multi-line editor or an input', () => {
    vi.spyOn(shortcutPlatform, 'getShortcutPlatform').mockReturnValue('darwin')
    const save = { key: 's', code: 'KeyS', metaKey: true }

    expect(textFieldClaimsActionKey({ target: document.createElement('textarea'), ...save })).toBe(
      true
    )
    expect(textFieldClaimsActionKey({ target: document.createElement('input'), ...save })).toBe(
      true
    )
  })
})

it('leaves app shortcuts with the app in the editors of "View all"', () => {
  vi.spyOn(shortcutPlatform, 'getShortcutPlatform').mockReturnValue('darwin')
  const showExplorer = { key: 'e', code: 'KeyE', metaKey: true, shiftKey: true }
  const editor = document.createElement('div')
  editor.className = 'monaco-editor'
  editor.innerHTML = '<textarea class="inputarea"></textarea><textarea class="input"></textarea>'
  const [typingTarget, findField] = editor.querySelectorAll('textarea')

  expect(
    textFieldClaimsActionKey({ target: typingTarget, ...showExplorer }, 'sidebar.explorer.toggle')
  ).toBe(false)
  expect(
    textFieldClaimsActionKey({ target: findField, ...showExplorer }, 'sidebar.explorer.toggle')
  ).toBe(true)
})
