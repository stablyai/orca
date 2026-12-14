import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR
} from '../../../../../../shared/clipboard/clipboard-text'

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: toastError } }))

import { copyAgentLaunchPrompt } from './copy-agent-launch-prompt'
import { notifyAgentLaunchPromptNotSent } from './agent-launch-prompt-failure-notice'

const ipcWrapped = (message: string): Error =>
  new Error(`Error invoking remote method 'clipboard:writeText': Error: ${message}`)

describe('copyAgentLaunchPrompt', () => {
  const writeClipboardText = vi.fn<(text: string) => Promise<void>>()

  beforeEach(() => {
    vi.stubGlobal('window', { api: { ui: { writeClipboardText } } })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('returns true without an error toast when the clipboard write succeeds', async () => {
    writeClipboardText.mockResolvedValue(undefined)

    await expect(copyAgentLaunchPrompt('Fix the failing test')).resolves.toBe(true)
    expect(writeClipboardText).toHaveBeenCalledWith('Fix the failing test')
    expect(toastError).not.toHaveBeenCalled()
  })

  it('explains a too-large write through the IPC wrapper', async () => {
    writeClipboardText.mockRejectedValue(ipcWrapped(CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR))

    await expect(copyAgentLaunchPrompt('huge prompt')).resolves.toBe(false)
    expect(toastError).toHaveBeenCalledWith('Failed to copy prompt', {
      description: 'The text is too large to copy.'
    })
  })

  it('keeps unvetted main-process failure text out of the toast', async () => {
    writeClipboardText.mockRejectedValue(ipcWrapped('xclip exited with 1'))

    await expect(copyAgentLaunchPrompt('fallback prompt')).resolves.toBe(false)
    expect(toastError).toHaveBeenCalledWith('Failed to copy prompt', { description: undefined })
  })

  it('handles clipboard rejection from the launch prompt failure toast action', async () => {
    writeClipboardText.mockRejectedValue(ipcWrapped('clipboard unavailable'))

    notifyAgentLaunchPromptNotSent('claude', 'Continue refactoring')
    expect(toastError).toHaveBeenCalledTimes(1)

    const action = toastError.mock.calls[0]?.[1]?.action as { onClick: () => void } | undefined
    expect(action).toBeDefined()
    action?.onClick()

    await vi.waitFor(() => {
      expect(toastError).toHaveBeenCalledWith('Failed to copy prompt', { description: undefined })
    })
  })
})
