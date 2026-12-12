// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { copyConnectorDiagnostics } from './bot-connector-diagnostics-copy'

const MESSAGES = {
  exportFailed: 'Could not export diagnostics.',
  copied: 'Diagnostics copied to clipboard',
  copyFailed: 'Could not copy diagnostics to clipboard'
}

describe('copyConnectorDiagnostics', () => {
  const writeClipboardText = vi.fn()
  const navWriteText = vi.fn()

  beforeEach(() => {
    writeClipboardText.mockReset().mockResolvedValue(undefined)
    navWriteText.mockReset().mockRejectedValue(new DOMException('Document is not focused'))
    vi.spyOn(toast, 'success').mockImplementation(() => '')
    vi.spyOn(toast, 'error').mockImplementation(() => '')
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { ui: { writeClipboardText } }
    })
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: navWriteText }
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('writes via window.api.ui.writeClipboardText and surfaces export or clipboard failures', async () => {
    const ok = await copyConnectorDiagnostics(
      async () => ({ ok: true, value: { json: '{"app":"test"}' } }),
      MESSAGES
    )
    expect(ok).toBe(true)
    expect(writeClipboardText).toHaveBeenCalledWith('{"app":"test"}')
    expect(navWriteText).not.toHaveBeenCalled()
    expect(toast.success).toHaveBeenCalledWith(MESSAGES.copied)

    writeClipboardText.mockRejectedValueOnce(new Error('clipboard unavailable'))
    const failedCopy = await copyConnectorDiagnostics(
      async () => ({ ok: true, value: { json: '{"app":"test"}' } }),
      MESSAGES
    )
    expect(failedCopy).toBe(false)
    expect(toast.error).toHaveBeenCalledWith(MESSAGES.copyFailed, { description: undefined })

    const failedExport = await copyConnectorDiagnostics(
      async () => ({ ok: false, error: 'app_not_found' }),
      MESSAGES
    )
    expect(failedExport).toBe(false)
    expect(toast.error).toHaveBeenCalledWith(MESSAGES.exportFailed)
  })
})
