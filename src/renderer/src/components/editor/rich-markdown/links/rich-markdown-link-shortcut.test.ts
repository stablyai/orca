// @vitest-environment happy-dom

import { expect, it } from 'vitest'
import { isLinkEditorShortcut } from './rich-markdown-link-editor-shortcut'
import { handleRichMarkdownLinkShortcut } from './rich-markdown-link-shortcut'

function key(init: KeyboardEventInit): KeyboardEvent {
  return new KeyboardEvent('keydown', init)
}

it('accepts Ctrl+K on a non-Latin layout by its physical key', () => {
  expect(isLinkEditorShortcut(key({ ctrlKey: true, key: 'л', code: 'KeyK' }), 'win32')).toBe(true)
  expect(isLinkEditorShortcut(key({ ctrlKey: true, key: 'л', code: 'KeyK' }), 'linux')).toBe(true)
})

it('leaves Cmd+Option+K alone on macOS', () => {
  expect(isLinkEditorShortcut(key({ metaKey: true, key: 'k', code: 'KeyK' }), 'darwin')).toBe(true)
  expect(
    isLinkEditorShortcut(key({ metaKey: true, altKey: true, key: '˚', code: 'KeyK' }), 'darwin')
  ).toBe(false)
})

it('leaves Ctrl+K to the IME while it composes', () => {
  expect(isLinkEditorShortcut(key({ ctrlKey: true, key: 'Process', code: 'KeyK' }), 'win32')).toBe(
    false
  )
})

it('handles the shortcut in the rich Markdown editor', () => {
  const event = key({ ctrlKey: true, key: 'л', code: 'KeyK', cancelable: true })
  const handled = handleRichMarkdownLinkShortcut({
    editor: null,
    event,
    isEditing: false,
    platform: 'win32',
    root: null,
    setEditing: () => {},
    setLinkBubble: () => {}
  })
  expect(handled).toBe(true)
  expect(event.defaultPrevented).toBe(true)
})
