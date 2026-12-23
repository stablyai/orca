// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR } from '../../../../../../shared/clipboard/clipboard-text'

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: toastError, success: vi.fn() } }))

import { useRuntimePairingUrlCopy } from './use-runtime-pairing-url-copy'

const ipcWrapped = (message: string): Error =>
  new Error(`Error invoking remote method 'clipboard:writeText': Error: ${message}`)

async function copyWithRejection(error: Error): Promise<void> {
  vi.stubGlobal('api', { ui: { writeClipboardText: vi.fn().mockRejectedValue(error) } })
  const { result } = renderHook(() => useRuntimePairingUrlCopy({ current: true }))
  await act(() => result.current.copyGeneratedUrl('pairing', 'orca://pair'))
}

describe('useRuntimePairingUrlCopy', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('keeps native clipboard failure detail out of the toast', async () => {
    await copyWithRejection(ipcWrapped('xclip failed: /usr/bin/xclip exited 1'))

    expect(toastError).toHaveBeenCalledWith('Failed to copy URL.', { description: undefined })
  })

  it('explains a too-large write through the IPC wrapper', async () => {
    await copyWithRejection(ipcWrapped(CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR))

    expect(toastError).toHaveBeenCalledWith('Failed to copy URL.', {
      description: 'The text is too large to copy.'
    })
  })
})
