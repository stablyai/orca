// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR } from '../../../../../shared/clipboard/clipboard-text'

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn()
}))

vi.mock('sonner', () => ({
  toast: toastMocks
}))

import { copyPluginLogs } from './PluginDetailSections'

describe('copyPluginLogs', () => {
  const writeClipboardText = vi.fn()

  beforeEach(() => {
    toastMocks.success.mockReset()
    toastMocks.error.mockReset()
    writeClipboardText.mockReset()
    Reflect.set(window, 'api', {
      ui: { writeClipboardText }
    })
  })

  it('copies plugin logs and shows a success toast', async () => {
    writeClipboardText.mockResolvedValue(undefined)

    await copyPluginLogs('12:00:00 info  plugin started')

    expect(writeClipboardText).toHaveBeenCalledWith('12:00:00 info  plugin started')
    expect(toastMocks.success).toHaveBeenCalledWith('Logs copied')
    expect(toastMocks.error).not.toHaveBeenCalled()
  })

  it('shows a clean error toast without leaking raw IPC errors on failure', async () => {
    writeClipboardText.mockRejectedValue(
      new Error("Error invoking remote method 'clipboard:writeText': Error: xclip failed")
    )

    await copyPluginLogs('12:00:00 info  plugin started')

    expect(toastMocks.success).not.toHaveBeenCalled()
    expect(toastMocks.error).toHaveBeenCalledWith("Couldn't copy the logs.", {
      description: undefined
    })
  })

  it('includes the vetted description when logs exceed the clipboard write limit', async () => {
    const oversizedError = new Error(
      "Error invoking remote method 'clipboard:writeText': Error: " +
        CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR
    )
    writeClipboardText.mockRejectedValue(oversizedError)

    await copyPluginLogs('12:00:00 info  plugin started')

    expect(toastMocks.success).not.toHaveBeenCalled()
    expect(toastMocks.error).toHaveBeenCalledWith("Couldn't copy the logs.", {
      description: 'The text is too large to copy.'
    })
  })
})
