// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { routeNativeChatRootKeyToInput } from '../composer/focus/native-chat-root-key-routing'
import { useNativeChatPasteBridge } from './use-native-chat-paste-bridge'

const MAC_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Electron/39.0.0 Safari/537.36'
const performNativePaste = vi.fn()

beforeEach(() => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(MAC_UA)
  vi.stubGlobal('api', { ui: { performNativePaste } })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  performNativePaste.mockReset()
  document.body.replaceChildren()
})

function mountChatRoot(): { transcript: HTMLElement; editor: HTMLElement } {
  const root = document.createElement('div')
  const transcript = document.createElement('div')
  transcript.tabIndex = -1
  const editor = document.createElement('div')
  editor.contentEditable = 'true'
  root.append(transcript, editor)
  document.body.append(root)
  root.addEventListener('keydown', (event) => routeNativeChatRootKeyToInput(event, null, editor), {
    capture: true
  })
  renderHook(() =>
    useNativeChatPasteBridge({ rootRef: { current: root }, composerRef: { current: null } })
  )
  return { transcript, editor }
}

function pressCmdShiftV(target: HTMLElement): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: 'v',
    code: 'KeyV',
    metaKey: true,
    shiftKey: true,
    bubbles: true,
    cancelable: true
  })
  target.dispatchEvent(event)
  return event
}

it('pastes Cmd+Shift+V in a chat input as plain text on macOS', () => {
  const { editor } = mountChatRoot()
  editor.focus()

  expect(pressCmdShiftV(editor).defaultPrevented).toBe(true)
  expect(performNativePaste).toHaveBeenCalledExactlyOnceWith({ mode: 'paste-and-match-style' })
})

it('focuses the chat input and pastes plain text once when pressed on the transcript', () => {
  const { transcript, editor } = mountChatRoot()
  transcript.focus()

  expect(pressCmdShiftV(transcript).defaultPrevented).toBe(true)
  expect(document.activeElement).toBe(editor)
  expect(performNativePaste).toHaveBeenCalledExactlyOnceWith({ mode: 'paste-and-match-style' })
})
