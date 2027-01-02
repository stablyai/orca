// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { globalShortcutTargetYields } from '../plugins/commands/plugin-command-keybindings'
import * as shortcutPlatform from './shortcut-platform'

afterEach(() => {
  vi.restoreAllMocks()
})

function keyEventForInput(
  overrides: Partial<Parameters<typeof globalShortcutTargetYields>[0]>
): Parameters<typeof globalShortcutTargetYields>[0] {
  const input = document.createElement('input')
  return {
    target: input,
    key: '',
    code: '',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    altGraph: false,
    ...overrides
  }
}

describe('globalShortcutTargetYields for plugin shortcuts in plain text inputs', () => {
  it('allows non-editing modifier plugin chords in plain inputs on macOS', () => {
    vi.spyOn(shortcutPlatform, 'getShortcutPlatform').mockReturnValue('darwin')

    const ctrlShift2 = keyEventForInput({
      key: '@',
      code: 'Digit2',
      ctrlKey: true,
      shiftKey: true
    })
    const cmdAltY = keyEventForInput({
      key: '¥',
      code: 'KeyY',
      metaKey: true,
      altKey: true
    })

    expect(globalShortcutTargetYields(ctrlShift2, 'darwin', undefined, { context: 'app' })).toBe(
      false
    )
    expect(globalShortcutTargetYields(cmdAltY, 'darwin', undefined, { context: 'app' })).toBe(false)
  })

  it('allows non-editing modifier plugin chords in plain inputs on Windows/Linux while keeping Ctrl+C', () => {
    vi.spyOn(shortcutPlatform, 'getShortcutPlatform').mockReturnValue('win32')

    const ctrlShift2 = keyEventForInput({
      key: '@',
      code: 'Digit2',
      ctrlKey: true,
      shiftKey: true
    })
    const ctrlC = keyEventForInput({
      key: 'c',
      code: 'KeyC',
      ctrlKey: true
    })

    expect(globalShortcutTargetYields(ctrlShift2, 'win32', undefined, { context: 'app' })).toBe(
      false
    )
    expect(globalShortcutTargetYields(ctrlC, 'win32', undefined, { context: 'app' })).toBe(true)
  })

  it('keeps typing, editing, IME, and navigation keys with the plain input', () => {
    vi.spyOn(shortcutPlatform, 'getShortcutPlatform').mockReturnValue('darwin')

    const editingCases = [
      keyEventForInput({ key: 'a', code: 'KeyA' }),
      keyEventForInput({ key: 'A', code: 'KeyA', shiftKey: true }),
      keyEventForInput({ key: 'c', code: 'KeyC', metaKey: true }),
      keyEventForInput({ key: 'v', code: 'KeyV', metaKey: true }),
      keyEventForInput({ key: 'a', code: 'KeyA', ctrlKey: true }),
      keyEventForInput({ key: 'é', code: 'KeyE', altKey: true }),
      keyEventForInput({ key: 'Enter', code: 'Enter' }),
      keyEventForInput({ key: 'Escape', code: 'Escape' }),
      keyEventForInput({ key: 'Backspace', code: 'Backspace' }),
      keyEventForInput({ key: 'ArrowLeft', code: 'ArrowLeft' }),
      keyEventForInput({
        key: '@',
        code: 'Digit2',
        ctrlKey: true,
        shiftKey: true,
        isComposing: true
      })
    ]

    for (const event of editingCases) {
      expect(globalShortcutTargetYields(event, 'darwin', undefined, { context: 'app' })).toBe(true)
    }
  })

  it('keeps formatting and save chords with rich contenteditable editors and textareas', () => {
    vi.spyOn(shortcutPlatform, 'getShortcutPlatform').mockReturnValue('darwin')

    const richEditor = document.createElement('div')
    richEditor.setAttribute('contenteditable', 'true')
    const textarea = document.createElement('textarea')

    for (const target of [richEditor, textarea]) {
      const cmdI = keyEventForInput({ target, key: 'i', code: 'KeyI', metaKey: true })
      const cmdS = keyEventForInput({ target, key: 's', code: 'KeyS', metaKey: true })
      expect(globalShortcutTargetYields(cmdI, 'darwin', undefined, { context: 'app' })).toBe(true)
      expect(globalShortcutTargetYields(cmdS, 'darwin', undefined, { context: 'app' })).toBe(true)
    }
  })
})
