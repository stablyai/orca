import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR } from '../../../../../shared/clipboard/clipboard-text'

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: toastError } }))

import { copyChecksPanelText } from './checks-panel-clipboard'

const ipcWrapped = (message: string): Error =>
  new Error(`Error invoking remote method 'clipboard:writeText': Error: ${message}`)

describe('copyChecksPanelText', () => {
  const writeClipboardText = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('window', { api: { ui: { writeClipboardText } } })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('copies text and invokes onCopied on success', async () => {
    writeClipboardText.mockResolvedValue(undefined)
    const onCopied = vi.fn()

    await expect(copyChecksPanelText('FAIL src/app.test.ts', onCopied)).resolves.toBe(true)

    expect(writeClipboardText).toHaveBeenCalledWith('FAIL src/app.test.ts')
    expect(onCopied).toHaveBeenCalledTimes(1)
    expect(toastError).not.toHaveBeenCalled()
  })

  it('keeps unvetted main-process failure text out of the toast and skips onCopied', async () => {
    writeClipboardText.mockRejectedValue(ipcWrapped('NSPasteboard busy'))
    const onCopied = vi.fn()

    await expect(copyChecksPanelText('FAIL src/app.test.ts', onCopied)).resolves.toBe(false)

    expect(onCopied).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledWith("Couldn't copy", { description: undefined })
  })

  it('includes the vetted description when the log or comment exceeds the size limit', async () => {
    writeClipboardText.mockRejectedValue(ipcWrapped(CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR))
    const onCopied = vi.fn()

    await expect(copyChecksPanelText('FAIL src/app.test.ts', onCopied)).resolves.toBe(false)

    expect(onCopied).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledWith("Couldn't copy", {
      description: 'The text is too large to copy.'
    })
  })
})
