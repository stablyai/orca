import { expect, it } from 'vitest'
import { isActivityFilterFocusShortcut } from './activity-filter-focus-shortcut'

const ctrl = { altKey: false, ctrlKey: true, isComposing: false, metaKey: false, shiftKey: false }

it('accepts Ctrl+F on a non-Latin layout by its physical key', () => {
  expect(isActivityFilterFocusShortcut({ ...ctrl, key: 'а', code: 'KeyF' }, 'win32', {})).toBe(true)
})

it('keeps the logical letter on remapped Latin layouts', () => {
  // Dvorak: physical KeyF types u, physical KeyY types f.
  expect(isActivityFilterFocusShortcut({ ...ctrl, key: 'u', code: 'KeyF' }, 'win32', {})).toBe(
    false
  )
  expect(isActivityFilterFocusShortcut({ ...ctrl, key: 'f', code: 'KeyY' }, 'win32', {})).toBe(true)
})

it('follows a rebound page search shortcut', () => {
  const keybindings = { 'page.search': ['Mod+Shift+L'] }
  expect(
    isActivityFilterFocusShortcut({ ...ctrl, key: 'f', code: 'KeyF' }, 'win32', keybindings)
  ).toBe(false)
  expect(
    isActivityFilterFocusShortcut(
      { ...ctrl, shiftKey: true, key: 'L', code: 'KeyL' },
      'win32',
      keybindings
    )
  ).toBe(true)
})

it('leaves Ctrl+F to the IME while it composes', () => {
  expect(
    isActivityFilterFocusShortcut({ ...ctrl, key: 'Process', code: 'KeyF' }, 'win32', {})
  ).toBe(false)
  expect(
    isActivityFilterFocusShortcut(
      { ...ctrl, isComposing: true, key: 'f', code: 'KeyF' },
      'win32',
      {}
    )
  ).toBe(false)
})
