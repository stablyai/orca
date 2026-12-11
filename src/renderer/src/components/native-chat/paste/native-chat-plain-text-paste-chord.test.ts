// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { routeNativeChatRootKeyToInput } from '../composer/focus/native-chat-root-key-routing'
import { pasteNativeChatPlainTextOnMacChord } from './native-chat-plain-text-paste-chord'

const MAC_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Electron/39.0.0 Safari/537.36'
const LINUX_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Electron/39.0.0 Safari/537.36'
const CMD_SHIFT_V = { key: 'v', code: 'KeyV', metaKey: true, shiftKey: true }

describe('pasteNativeChatPlainTextOnMacChord', () => {
  const performNativePaste = vi.fn()
  const userAgent = vi.spyOn(navigator, 'userAgent', 'get')

  beforeEach(() => {
    userAgent.mockReturnValue(MAC_UA)
    vi.stubGlobal('api', { ui: { performNativePaste } })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    performNativePaste.mockReset()
    document.body.replaceChildren()
  })

  function pressInEditor(init: KeyboardEventInit): KeyboardEvent {
    const editor = document.createElement('div')
    editor.contentEditable = 'true'
    document.body.append(editor)
    editor.addEventListener('keydown', (keydown) =>
      pasteNativeChatPlainTextOnMacChord(keydown, isEditableTarget)
    )
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
    editor.dispatchEvent(event)
    return event
  }

  it('pastes Cmd+Shift+V in a chat input as plain text on macOS', () => {
    const event = pressInEditor(CMD_SHIFT_V)

    expect(event.defaultPrevented).toBe(true)
    expect(performNativePaste).toHaveBeenCalledExactlyOnceWith({ mode: 'paste-and-match-style' })
  })

  it('leaves other paste chords and other platforms alone', () => {
    const otherChords: KeyboardEventInit[] = [
      { key: 'v', code: 'KeyV', metaKey: true },
      { key: 'V', code: 'KeyV', ctrlKey: true, shiftKey: true },
      { key: 'v', code: 'KeyV', metaKey: true, altKey: true, shiftKey: true }
    ]
    for (const init of otherChords) {
      expect(pressInEditor(init).defaultPrevented).toBe(false)
    }
    userAgent.mockReturnValue(LINUX_UA)
    expect(pressInEditor(CMD_SHIFT_V).defaultPrevented).toBe(false)
    expect(performNativePaste).not.toHaveBeenCalled()
  })

  it('does not paste again when an earlier handler already claimed the chord', () => {
    const editor = document.createElement('div')
    editor.contentEditable = 'true'
    document.body.append(editor)
    editor.addEventListener('keydown', (keydown) => keydown.preventDefault())
    editor.addEventListener('keydown', (keydown) =>
      pasteNativeChatPlainTextOnMacChord(keydown, isEditableTarget)
    )
    editor.dispatchEvent(new KeyboardEvent('keydown', { cancelable: true, ...CMD_SHIFT_V }))

    expect(performNativePaste).not.toHaveBeenCalled()
  })

  it('focuses the chat input and pastes plain text when pressed on the transcript', () => {
    const root = document.createElement('div')
    const transcript = document.createElement('div')
    transcript.tabIndex = -1
    const answerInput = document.createElement('textarea')
    root.append(transcript, answerInput)
    document.body.append(root)
    transcript.focus()
    root.addEventListener('keydown', (keydown) =>
      routeNativeChatRootKeyToInput(keydown, null, answerInput)
    )
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...CMD_SHIFT_V })
    transcript.dispatchEvent(event)

    expect(document.activeElement).toBe(answerInput)
    expect(event.defaultPrevented).toBe(true)
    expect(performNativePaste).toHaveBeenCalledExactlyOnceWith({ mode: 'paste-and-match-style' })
  })
})
