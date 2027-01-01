// @vitest-environment happy-dom

import type React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  guardNativeChatMediaHistoryBeforeInput,
  handleNativeChatMediaDialogKey
} from './native-chat-media-viewport-keys'

const WINDOWS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function dialogKey(
  key: string,
  {
    target = document.createElement('div'),
    ctrlKey = false,
    metaKey = false,
    shiftKey = false,
    altKey = false,
    defaultPrevented = false
  }: {
    target?: EventTarget
    ctrlKey?: boolean
    metaKey?: boolean
    shiftKey?: boolean
    altKey?: boolean
    defaultPrevented?: boolean
  } = {}
) {
  const event = {
    key,
    code: `Key${key.toUpperCase()}`,
    ctrlKey,
    metaKey,
    shiftKey,
    altKey,
    target,
    defaultPrevented,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn()
  }
  return event as unknown as React.KeyboardEvent<HTMLDivElement> & {
    preventDefault: ReturnType<typeof vi.fn>
    stopPropagation: ReturnType<typeof vi.fn>
  }
}

function dialog(overrides: Partial<Parameters<typeof handleNativeChatMediaDialogKey>[1]> = {}) {
  const editor = { undo: vi.fn(() => true), redo: vi.fn(() => true) }
  const actions = {
    editor,
    annotating: true,
    canAnnotate: true,
    step: null,
    startAnnotating: vi.fn(),
    finishAnnotating: vi.fn(),
    togglePanel: vi.fn(),
    togglePlay: null,
    ...overrides
  }
  const press = (
    event: ReturnType<typeof dialogKey>
  ): ReturnType<typeof handleNativeChatMediaDialogKey> =>
    handleNativeChatMediaDialogKey(event, actions)
  return { editor, actions, press }
}

function beforeInput(inputType: string, target: EventTarget) {
  return {
    inputType,
    target,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn()
  }
}

describe('handleNativeChatMediaDialogKey undo and redo', () => {
  it('keeps Ctrl+Z in the annotation editor on the media viewport', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS_UA)
    const { editor, press } = dialog()
    const event = dialogKey('z', { ctrlKey: true })
    press(event)
    expect(editor.undo).toHaveBeenCalledTimes(1)
    expect(editor.redo).not.toHaveBeenCalled()
    expect(event.preventDefault).toHaveBeenCalled()
    expect(event.stopPropagation).toHaveBeenCalled()
  })

  it('leaves undo and redo of note text to the note field', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS_UA)
    const { editor, press } = dialog()
    const textarea = document.createElement('textarea')
    for (const event of [
      dialogKey('z', { target: textarea, ctrlKey: true }),
      dialogKey('y', { target: textarea, ctrlKey: true }),
      dialogKey('z', { target: textarea, ctrlKey: true, shiftKey: true })
    ]) {
      press(event)
      expect(event.preventDefault).not.toHaveBeenCalled()
      expect(event.stopPropagation).not.toHaveBeenCalled()
    }
    expect(editor.undo).not.toHaveBeenCalled()
    expect(editor.redo).not.toHaveBeenCalled()
  })

  it('redoes with Ctrl+Y on Windows, as well as Ctrl+Shift+Z', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS_UA)
    const { editor, press } = dialog()
    const ctrlY = dialogKey('y', { ctrlKey: true })
    press(ctrlY)
    expect(editor.redo).toHaveBeenCalledTimes(1)
    expect(ctrlY.preventDefault).toHaveBeenCalled()
    expect(ctrlY.stopPropagation).toHaveBeenCalled()
    press(dialogKey('z', { ctrlKey: true, shiftKey: true }))
    expect(editor.redo).toHaveBeenCalledTimes(2)
    expect(editor.undo).not.toHaveBeenCalled()
  })

  it('leaves Ctrl+Y alone on macOS, where redo is Cmd+Shift+Z', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(MAC_UA)
    const { editor, press } = dialog()
    const ctrlY = dialogKey('y', { ctrlKey: true })
    press(ctrlY)
    expect(editor.redo).not.toHaveBeenCalled()
    expect(editor.undo).not.toHaveBeenCalled()
    expect(ctrlY.preventDefault).not.toHaveBeenCalled()
    press(dialogKey('z', { metaKey: true, shiftKey: true }))
    press(dialogKey('z', { metaKey: true }))
    expect(editor.redo).toHaveBeenCalledTimes(1)
    expect(editor.undo).toHaveBeenCalledTimes(1)
  })

  it('claims undo even when the annotation history has nothing to undo', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS_UA)
    const { press } = dialog({
      editor: { undo: vi.fn(() => false), redo: vi.fn(() => false) },
      annotating: false
    })
    const event = dialogKey('z', { ctrlKey: true })
    press(event)
    expect(event.preventDefault).toHaveBeenCalled()
    expect(event.stopPropagation).toHaveBeenCalled()
  })

  it('still types plain letters in the note field without triggering viewer shortcuts', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS_UA)
    const { actions, press } = dialog()
    const event = dialogKey('c', { target: document.createElement('textarea') })
    press(event)
    expect(actions.startAnnotating).not.toHaveBeenCalled()
    expect(actions.finishAnnotating).not.toHaveBeenCalled()
    expect(event.preventDefault).not.toHaveBeenCalled()
  })
})

describe('guardNativeChatMediaHistoryBeforeInput', () => {
  function mount() {
    const dialog = document.createElement('div')
    const textarea = document.createElement('textarea')
    dialog.append(textarea)
    document.body.append(dialog)
    const composer = document.createElement('div')
    composer.contentEditable = 'true'
    document.body.append(composer)
    return { dialog, textarea, composer }
  }

  it('blocks a history undo aimed at the composer while the dialog has focus', () => {
    const { dialog, textarea, composer } = mount()
    textarea.focus()
    const event = beforeInput('historyUndo', composer)
    expect(guardNativeChatMediaHistoryBeforeInput(event, dialog)).toBe(true)
    expect(event.preventDefault).toHaveBeenCalled()
    expect(event.stopPropagation).toHaveBeenCalled()
  })

  it('blocks a history redo aimed outside the dialog as well', () => {
    const { dialog, textarea, composer } = mount()
    textarea.focus()
    const event = beforeInput('historyRedo', composer)
    expect(guardNativeChatMediaHistoryBeforeInput(event, dialog)).toBe(true)
    expect(event.preventDefault).toHaveBeenCalled()
    expect(event.stopPropagation).toHaveBeenCalled()
  })

  it('lets the note field undo and redo its own text', () => {
    const { dialog, textarea } = mount()
    textarea.focus()
    for (const inputType of ['historyUndo', 'historyRedo']) {
      const event = beforeInput(inputType, textarea)
      expect(guardNativeChatMediaHistoryBeforeInput(event, dialog)).toBe(false)
      expect(event.preventDefault).not.toHaveBeenCalled()
      expect(event.stopPropagation).not.toHaveBeenCalled()
    }
  })

  it('ignores history steps while focus is outside the dialog', () => {
    const { dialog, composer } = mount()
    composer.focus()
    const event = beforeInput('historyUndo', composer)
    expect(guardNativeChatMediaHistoryBeforeInput(event, dialog)).toBe(false)
    expect(event.preventDefault).not.toHaveBeenCalled()
  })

  it('ignores other edits aimed outside the dialog', () => {
    const { dialog, textarea, composer } = mount()
    textarea.focus()
    const event = beforeInput('insertText', composer)
    expect(guardNativeChatMediaHistoryBeforeInput(event, dialog)).toBe(false)
    expect(event.preventDefault).not.toHaveBeenCalled()
  })
})
