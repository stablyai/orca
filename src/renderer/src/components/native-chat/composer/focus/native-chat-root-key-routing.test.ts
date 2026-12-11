// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { routeNativeChatRootKeyToInput } from './native-chat-root-key-routing'

const MAC_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Electron/39.0.0 Safari/537.36'

describe('routeNativeChatRootKeyToInput', () => {
  const performNativePaste = vi.fn()

  beforeEach(() => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(MAC_UA)
    vi.stubGlobal('api', { ui: { performNativePaste } })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    performNativePaste.mockReset()
    document.body.replaceChildren()
  })

  function pressFromTranscript(init: KeyboardEventInit): {
    event: KeyboardEvent
    answerInput: HTMLTextAreaElement
  } {
    const root = document.createElement('div')
    root.dataset.nativeChatRoot = 'true'
    const transcript = document.createElement('div')
    transcript.tabIndex = -1
    const answerInput = document.createElement('textarea')
    root.append(transcript, answerInput)
    document.body.append(root)
    transcript.focus()
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
    root.addEventListener('keydown', (keydown) =>
      routeNativeChatRootKeyToInput(keydown, null, answerInput)
    )
    transcript.dispatchEvent(event)
    return { event, answerInput }
  }

  it('pastes Cmd+Shift+V as plain text into the chat input on macOS', () => {
    const { event, answerInput } = pressFromTranscript({
      key: 'v',
      code: 'KeyV',
      metaKey: true,
      shiftKey: true
    })

    expect(document.activeElement).toBe(answerInput)
    expect(event.defaultPrevented).toBe(true)
    expect(performNativePaste).toHaveBeenCalledExactlyOnceWith({ mode: 'paste-and-match-style' })
  })

  it('leaves Cmd+V to the native paste after focusing the chat input', () => {
    const { event, answerInput } = pressFromTranscript({ key: 'v', code: 'KeyV', metaKey: true })

    expect(document.activeElement).toBe(answerInput)
    expect(event.defaultPrevented).toBe(false)
    expect(performNativePaste).not.toHaveBeenCalled()
  })
})
