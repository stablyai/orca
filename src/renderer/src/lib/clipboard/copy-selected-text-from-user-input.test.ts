// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copySelectedTextFromUserInput } from './copy-selected-text-from-user-input'

const performNativeSelectionAction = vi.fn<(action: 'copy' | 'select-all') => Promise<boolean>>()
const writeClipboardText = vi.fn<(text: string) => Promise<void>>()

describe('copySelectedTextFromUserInput dispatch acknowledgement', () => {
  beforeEach(() => {
    performNativeSelectionAction.mockReset().mockResolvedValue(true)
    writeClipboardText.mockReset().mockResolvedValue(undefined)
    vi.stubGlobal('api', {
      platform: { get: () => ({ platform: 'linux', displayServer: 'wayland' }) },
      ui: { performNativeSelectionAction }
    })
  })

  afterEach(() => {
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('keeps a dispatched native copy on the focused connection', async () => {
    const beforeNativeCopy = vi.fn()

    await copySelectedTextFromUserInput({
      text: 'selected text',
      writeClipboardText,
      beforeNativeCopy
    })

    expect(beforeNativeCopy.mock.invocationCallOrder[0]).toBeLessThan(
      performNativeSelectionAction.mock.invocationCallOrder[0]!
    )
    expect(performNativeSelectionAction).toHaveBeenCalledExactlyOnceWith('copy')
    expect(writeClipboardText).not.toHaveBeenCalled()
  })

  it('binds the native copy event to the captured selection even if focus shifts before copy runs', async () => {
    const otherPane = document.createElement('div')
    document.body.appendChild(otherPane)
    const otherPaneListener = vi.fn((event: ClipboardEvent) => {
      event.clipboardData?.setData('text/plain', 'other pane text')
    })
    otherPane.addEventListener('copy', otherPaneListener, true)

    await copySelectedTextFromUserInput({
      text: 'captured text from pane A',
      writeClipboardText
    })

    const setData = vi.fn()
    const copyEvent = new Event('copy', { bubbles: true, cancelable: true })
    Object.defineProperty(copyEvent, 'clipboardData', { value: { setData } })
    otherPane.dispatchEvent(copyEvent)

    expect(setData).toHaveBeenCalledExactlyOnceWith('text/plain', 'captured text from pane A')
    expect(copyEvent.defaultPrevented).toBe(true)
    expect(otherPaneListener).not.toHaveBeenCalled()
  })

  it.each(['declined', 'rejected'] as const)(
    'publishes the selected text through the existing writer when native dispatch is %s',
    async (failure) => {
      if (failure === 'declined') {
        performNativeSelectionAction.mockResolvedValue(false)
      } else {
        performNativeSelectionAction.mockRejectedValue(new Error('native IPC unavailable'))
      }

      await copySelectedTextFromUserInput({ text: '한글 😀', writeClipboardText })

      expect(performNativeSelectionAction).toHaveBeenCalledExactlyOnceWith('copy')
      expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith('한글 😀')
    }
  )
})
