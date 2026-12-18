import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR } from '../../../../../shared/clipboard/clipboard-text'

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: toastError, message: vi.fn() } }))

import { copyAgentSessionContext } from './copy-agent-session-context'

const ipcWrapped = (message: string): Error =>
  new Error(`Error invoking remote method 'clipboard:writeTerminalText': Error: ${message}`)

describe('copyAgentSessionContext', () => {
  const writeTerminalClipboardText = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('window', { api: { ui: { writeTerminalClipboardText } } })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('keeps unvetted main-process failure text out of the toast', async () => {
    writeTerminalClipboardText.mockRejectedValue(ipcWrapped('Too many pending clipboard writes'))

    await expect(copyAgentSessionContext('hello', vi.fn(), 'empty')).resolves.toBe(false)

    expect(toastError).toHaveBeenCalledWith('Failed to copy context.', { description: undefined })
  })

  it('explains a too-large write through the IPC wrapper', async () => {
    writeTerminalClipboardText.mockRejectedValue(ipcWrapped(CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR))

    await copyAgentSessionContext('hello', vi.fn(), 'empty')

    expect(toastError).toHaveBeenCalledWith('Failed to copy context.', {
      description: 'The text is too large to copy.'
    })
  })
})
