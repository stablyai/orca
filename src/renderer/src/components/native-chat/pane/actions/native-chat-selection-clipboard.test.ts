import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR } from '../../../../../../shared/clipboard/clipboard-text'

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: toastError } }))

import { copyNativeChatSelectedText } from './native-chat-selection-clipboard'

const ipcWrapped = (message: string): Error =>
  new Error(`Error invoking remote method 'clipboard:writeText': Error: ${message}`)

describe('copyNativeChatSelectedText', () => {
  const writeClipboardText = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('window', { api: { ui: { writeClipboardText } } })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('copies the selected text on success without showing an error toast', async () => {
    writeClipboardText.mockResolvedValue(undefined)

    await expect(copyNativeChatSelectedText('agent output')).resolves.toBe(true)

    expect(writeClipboardText).toHaveBeenCalledWith('agent output')
    expect(toastError).not.toHaveBeenCalled()
  })

  it('keeps unvetted main-process failure text out of the toast on generic failure', async () => {
    writeClipboardText.mockRejectedValue(ipcWrapped('NSPasteboard busy'))

    await expect(copyNativeChatSelectedText('agent output')).resolves.toBe(false)

    expect(toastError).toHaveBeenCalledWith("Couldn't copy", { description: undefined })
  })

  it('includes the vetted description when the selection exceeds the clipboard limit', async () => {
    writeClipboardText.mockRejectedValue(ipcWrapped(CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR))

    await expect(copyNativeChatSelectedText('agent output')).resolves.toBe(false)

    expect(toastError).toHaveBeenCalledWith("Couldn't copy", {
      description: 'The text is too large to copy.'
    })
  })
})
