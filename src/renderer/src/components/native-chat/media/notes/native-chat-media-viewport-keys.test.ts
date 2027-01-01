// @vitest-environment happy-dom

import type React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleNativeChatMediaDialogKey } from './native-chat-media-viewport-keys'

const WINDOWS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'

afterEach(() => {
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
    ...options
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
    defaultPrevented: options.defaultPrevented ?? false,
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

describe('handleNativeChatMediaDialogKey undo and redo', () => {
  it('keeps Ctrl+Z in the annotation editor, including while a note is typed', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS_UA)
    const { editor, press } = dialog()
    for (const target of [document.createElement('div'), document.createElement('textarea')]) {
      const event = dialogKey('z', { target, ctrlKey: true })
      press(event)
      expect(event.preventDefault).toHaveBeenCalled()
      expect(event.stopPropagation).toHaveBeenCalled()
    }
    expect(editor.undo).toHaveBeenCalledTimes(2)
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
