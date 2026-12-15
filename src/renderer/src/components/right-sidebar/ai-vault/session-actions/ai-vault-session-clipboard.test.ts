import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR } from '../../../../../../shared/clipboard/clipboard-text'

const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn()
}))

vi.mock('sonner', () => ({
  toast: {
    success: toastSuccess,
    error: toastError
  }
}))

import { copyAiVaultClipboardText } from './ai-vault-session-clipboard'

const ipcWrapped = (message: string): Error =>
  new Error(`Error invoking remote method 'clipboard:writeText': Error: ${message}`)

describe('copyAiVaultClipboardText', () => {
  const writeClipboardText = vi.fn<(text: string) => Promise<void>>()

  beforeEach(() => {
    vi.stubGlobal('window', { api: { ui: { writeClipboardText } } })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('shows the success toast when the clipboard write succeeds', async () => {
    writeClipboardText.mockResolvedValue(undefined)

    await copyAiVaultClipboardText({
      text: 'claude --resume abc',
      successMessage: 'Resume command copied',
      failureMessage: 'Failed to copy command.'
    })

    expect(writeClipboardText).toHaveBeenCalledWith('claude --resume abc')
    expect(toastSuccess).toHaveBeenCalledWith('Resume command copied')
    expect(toastError).not.toHaveBeenCalled()
  })

  it('explains a too-large clipboard write through the IPC wrapper', async () => {
    writeClipboardText.mockRejectedValue(ipcWrapped(CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR))

    await copyAiVaultClipboardText({
      text: 'huge value',
      successMessage: 'Session ID copied',
      failureMessage: 'Failed to copy Session ID'
    })

    expect(toastSuccess).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledWith('Failed to copy Session ID', {
      description: 'The text is too large to copy.'
    })
  })

  it('keeps unvetted IPC and native clipboard failure text out of the toast', async () => {
    writeClipboardText.mockRejectedValue(ipcWrapped('xclip exited with 1'))

    await copyAiVaultClipboardText({
      text: 'claude --resume abc',
      successMessage: 'Resume command copied',
      failureMessage: 'Failed to copy command.'
    })

    expect(toastSuccess).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledWith('Failed to copy command.', { description: undefined })
  })
})
