import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR } from '../../../../shared/clipboard/clipboard-text'

const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn()
}))
vi.mock('sonner', () => ({ toast: { success: toastSuccess, error: toastError } }))

import { copyBotFolderPath } from './bot-folder-path-clipboard'

const ipcWrapped = (message: string): Error =>
  new Error(`Error invoking remote method 'clipboard:writeText': Error: ${message}`)

describe('copyBotFolderPath', () => {
  const writeClipboardText = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('window', { api: { ui: { writeClipboardText } } })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('copies the folder path and shows a success toast when requested', async () => {
    writeClipboardText.mockResolvedValue(undefined)

    await expect(
      copyBotFolderPath('/Users/alice/bots/helper', { successMessage: 'Path copied' })
    ).resolves.toBe(true)

    expect(writeClipboardText).toHaveBeenCalledWith('/Users/alice/bots/helper')
    expect(toastSuccess).toHaveBeenCalledWith('Path copied')
    expect(toastError).not.toHaveBeenCalled()
  })

  it('copies the folder path without a success toast when none is provided', async () => {
    writeClipboardText.mockResolvedValue(undefined)

    await expect(copyBotFolderPath('/Users/alice/bots/helper')).resolves.toBe(true)

    expect(writeClipboardText).toHaveBeenCalledWith('/Users/alice/bots/helper')
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(toastError).not.toHaveBeenCalled()
  })

  it('keeps unvetted main-process failure text out of the toast and skips success', async () => {
    writeClipboardText.mockRejectedValue(ipcWrapped('NSPasteboard busy'))

    await expect(
      copyBotFolderPath('/Users/alice/bots/helper', { successMessage: 'Path copied' })
    ).resolves.toBe(false)

    expect(toastSuccess).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledWith("Couldn't copy the path.", { description: undefined })
  })

  it('includes the vetted description when the clipboard write is too large', async () => {
    writeClipboardText.mockRejectedValue(ipcWrapped(CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR))

    await expect(
      copyBotFolderPath('/Users/alice/bots/helper', { successMessage: 'Path copied' })
    ).resolves.toBe(false)

    expect(toastSuccess).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledWith("Couldn't copy the path.", {
      description: 'The text is too large to copy.'
    })
  })
})
