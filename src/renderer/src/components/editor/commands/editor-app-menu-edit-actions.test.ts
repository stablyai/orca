// @vitest-environment happy-dom

import { describe, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/react'
import { dispatchAppMenuSelectionAction } from '@/lib/app-commands/app-menu-selection-actions'
import { installPreviewTerminalAppMenuClipboard } from '@/components/standalone-terminal/input/preview-terminal-app-menu-clipboard'
import { createRichMarkdownEditorCodec } from '../rich-markdown/document/rich-markdown-source-transport'
import { createRichMarkdownExtensions } from '../rich-markdown/schema/rich-markdown-extensions'
import {
  installMonacoAppMenuEditActions,
  installMonacoDiffAppMenuEditActions,
  installRichMarkdownAppMenuEditActions
} from './editor-app-menu-edit-actions'

function fakeMonaco(focused: boolean) {
  const trigger = vi.fn()
  return { hasTextFocus: () => focused, trigger }
}

describe('editor app menu edit actions', () => {
  it('routes select-all, undo, and redo to focused Monaco and leaves copy and unfocused editors untouched', () => {
    const editor = fakeMonaco(true)
    const cleanup = installMonacoAppMenuEditActions(editor)
    try {
      expect(dispatchAppMenuSelectionAction('select-all')).toBe(true)
      expect(dispatchAppMenuSelectionAction('undo')).toBe(true)
      expect(dispatchAppMenuSelectionAction('redo')).toBe(true)
      expect(dispatchAppMenuSelectionAction('copy')).toBe(false)
      expect(editor.trigger.mock.calls).toEqual([
        ['app-menu', 'editor.action.selectAll', null],
        ['app-menu', 'undo', null],
        ['app-menu', 'redo', null]
      ])
    } finally {
      cleanup()
    }

    const unfocused = fakeMonaco(false)
    const cleanupUnfocused = installMonacoAppMenuEditActions(unfocused)
    try {
      expect(dispatchAppMenuSelectionAction('select-all')).toBe(false)
      expect(dispatchAppMenuSelectionAction('undo')).toBe(false)
      expect(dispatchAppMenuSelectionAction('redo')).toBe(false)
      expect(unfocused.trigger).not.toHaveBeenCalled()
    } finally {
      cleanupUnfocused()
    }
  })

  it('routes actions only to the focused pane of a Monaco diff editor', () => {
    const original = fakeMonaco(false)
    const modified = fakeMonaco(true)
    const cleanup = installMonacoDiffAppMenuEditActions({
      getOriginalEditor: () => original,
      getModifiedEditor: () => modified
    })
    try {
      expect(dispatchAppMenuSelectionAction('undo')).toBe(true)
      expect(original.trigger).not.toHaveBeenCalled()
      expect(modified.trigger.mock.calls).toEqual([['app-menu', 'undo', null]])
    } finally {
      cleanup()
    }
  })

  it('runs undo, redo, and select-all on a focused TipTap Markdown editor and skips external inputs', () => {
    const root = document.createElement('div')
    const externalInput = document.createElement('input')
    document.body.append(root, externalInput)
    const editor = new Editor({
      element: root,
      extensions: createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() }),
      content: '<p>hello</p>'
    })
    const cleanup = installRichMarkdownAppMenuEditActions(editor)
    try {
      editor.view.dom.focus()
      editor.commands.insertContentAt(editor.state.doc.content.size - 1, ' world')
      expect(editor.getText()).toBe('hello world')

      expect(dispatchAppMenuSelectionAction('undo')).toBe(true)
      expect(editor.getText()).toBe('hello')

      expect(dispatchAppMenuSelectionAction('redo')).toBe(true)
      expect(editor.getText()).toBe('hello world')

      expect(dispatchAppMenuSelectionAction('select-all')).toBe(true)
      expect(editor.state.selection.from).toBe(0)
      expect(editor.state.selection.to).toBe(editor.state.doc.content.size)

      expect(dispatchAppMenuSelectionAction('copy')).toBe(false)

      externalInput.focus()
      expect(dispatchAppMenuSelectionAction('undo')).toBe(false)
      expect(dispatchAppMenuSelectionAction('redo')).toBe(false)
      expect(dispatchAppMenuSelectionAction('select-all')).toBe(false)
      expect(editor.getText()).toBe('hello world')
    } finally {
      cleanup()
      editor.destroy()
      root.remove()
      externalInput.remove()
    }
  })

  it('blocks undo and redo while read-only even if a descendant control is focused, while keeping select-all', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const onUpdate = vi.fn()
    const editor = new Editor({
      element: root,
      extensions: createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() }),
      content: '<pre><code>const x = 1</code></pre>',
      onUpdate
    })
    const cleanup = installRichMarkdownAppMenuEditActions(editor)
    try {
      editor.commands.insertContentAt(editor.state.doc.content.size - 1, '2')
      expect(editor.getText()).toContain('const x = 12')

      editor.setEditable(false)
      onUpdate.mockClear()
      const selector = document.createElement('select')
      editor.view.dom.appendChild(selector)
      selector.focus()

      expect(dispatchAppMenuSelectionAction('undo')).toBe(false)
      expect(dispatchAppMenuSelectionAction('redo')).toBe(false)
      expect(editor.getText()).toContain('const x = 12')
      expect(onUpdate).not.toHaveBeenCalled()

      expect(dispatchAppMenuSelectionAction('select-all')).toBe(true)
      expect(editor.state.selection.from).toBe(0)
      expect(editor.state.selection.to).toBe(editor.state.doc.content.size)
    } finally {
      cleanup()
      editor.destroy()
      root.remove()
    }
  })

  it('does not treat undo or redo as copy in a focused preview terminal', () => {
    const container = document.createElement('div')
    const focusTarget = document.createElement('div')
    focusTarget.tabIndex = 0
    container.appendChild(focusTarget)
    document.body.appendChild(container)
    const previousApi = Object.getOwnPropertyDescriptor(window, 'api')
    const writeTerminalClipboardText = vi.fn(async () => {})
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { ui: { writeTerminalClipboardText } }
    })
    const cleanup = installPreviewTerminalAppMenuClipboard({
      container,
      getTerminal: () => ({
        getSelection: () => 'selected output',
        selectAll: () => {},
        clearSelection: () => {}
      }),
      pasteClipboardText: () => {}
    })
    try {
      focusTarget.focus()
      expect(dispatchAppMenuSelectionAction('undo')).toBe(false)
      expect(dispatchAppMenuSelectionAction('redo')).toBe(false)
      expect(writeTerminalClipboardText).not.toHaveBeenCalled()
    } finally {
      cleanup()
      container.remove()
      if (previousApi) {
        Object.defineProperty(window, 'api', previousApi)
      } else {
        Reflect.deleteProperty(window, 'api')
      }
    }
  })
})
