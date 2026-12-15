import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR } from '../../../../../shared/clipboard/clipboard-text'

const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn()
}))
vi.mock('sonner', () => ({ toast: { success: toastSuccess, error: toastError } }))

import { copyLinearAdminInstallLink } from './linear-admin-link-clipboard'

const ipcWrapped = (message: string): Error =>
  new Error(`Error invoking remote method 'clipboard:writeText': Error: ${message}`)

describe('copyLinearAdminInstallLink', () => {
  const writeClipboardText = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('window', { api: { ui: { writeClipboardText } } })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('copies the install link, triggers onCopied, and shows a success toast', async () => {
    writeClipboardText.mockResolvedValue(undefined)
    const onCopied = vi.fn()

    await expect(
      copyLinearAdminInstallLink('https://linear.app/oauth/authorize?client_id=orca', {
        onCopied,
        copiedMessage: 'Link copied.',
        copyFailedMessage: 'Could not copy the link.'
      })
    ).resolves.toBe(true)

    expect(writeClipboardText).toHaveBeenCalledWith(
      'https://linear.app/oauth/authorize?client_id=orca'
    )
    expect(onCopied).toHaveBeenCalledTimes(1)
    expect(toastSuccess).toHaveBeenCalledWith('Link copied.')
    expect(toastError).not.toHaveBeenCalled()
  })

  it('keeps unvetted main-process failure text out of the toast and skips onCopied', async () => {
    writeClipboardText.mockRejectedValue(ipcWrapped('NSPasteboard busy'))
    const onCopied = vi.fn()

    await expect(
      copyLinearAdminInstallLink('https://linear.app/oauth/authorize?client_id=orca', {
        onCopied,
        copiedMessage: 'Link copied.',
        copyFailedMessage: 'Could not copy the link.'
      })
    ).resolves.toBe(false)

    expect(onCopied).not.toHaveBeenCalled()
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledWith('Could not copy the link.', { description: undefined })
  })

  it('includes the vetted description when the clipboard write is too large', async () => {
    writeClipboardText.mockRejectedValue(ipcWrapped(CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR))
    const onCopied = vi.fn()

    await expect(
      copyLinearAdminInstallLink('https://linear.app/oauth/authorize?client_id=orca', {
        onCopied,
        copiedMessage: 'Link copied.',
        copyFailedMessage: 'Could not copy the link.'
      })
    ).resolves.toBe(false)

    expect(onCopied).not.toHaveBeenCalled()
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledWith('Could not copy the link.', {
      description: 'The text is too large to copy.'
    })
  })
})
