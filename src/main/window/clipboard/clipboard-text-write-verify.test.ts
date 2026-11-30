import { beforeEach, describe, expect, it, vi } from 'vitest'

const { clipboard } = vi.hoisted(() => ({
  clipboard: { readText: vi.fn(), writeText: vi.fn() }
}))
vi.mock('electron', () => ({ clipboard }))

import {
  CLIPBOARD_WRITE_VERIFICATION_FAILED_ERROR,
  writeClipboardTextAndVerify
} from './clipboard-text-write-verify'

describe('writeClipboardTextAndVerify', () => {
  beforeEach(() => {
    clipboard.readText.mockReset()
    clipboard.writeText.mockReset().mockResolvedValue(undefined)
  })

  it('resolves when the read-back matches', async () => {
    clipboard.readText.mockResolvedValueOnce('old').mockResolvedValueOnce('new')
    await expect(writeClipboardTextAndVerify('new')).resolves.toBeUndefined()
    expect(clipboard.writeText).toHaveBeenCalledWith('new')
  })

  it('resolves when something newer replaced the clipboard before the read-back', async () => {
    clipboard.readText.mockResolvedValueOnce('old').mockResolvedValueOnce('newer')
    await expect(writeClipboardTextAndVerify('new')).resolves.toBeUndefined()
  })

  it('resolves when the clipboard already held the same text', async () => {
    clipboard.readText.mockResolvedValue('new')
    await expect(writeClipboardTextAndVerify('new')).resolves.toBeUndefined()
  })

  it('still writes and resolves when the first read fails', async () => {
    clipboard.readText.mockRejectedValueOnce(new Error('read failed')).mockResolvedValueOnce('old')
    await expect(writeClipboardTextAndVerify('new')).resolves.toBeUndefined()
    expect(clipboard.writeText).toHaveBeenCalledWith('new')
  })

  it('rejects when the clipboard is unchanged after the write', async () => {
    clipboard.readText.mockResolvedValue('old')
    await expect(writeClipboardTextAndVerify('new')).rejects.toThrow(
      CLIPBOARD_WRITE_VERIFICATION_FAILED_ERROR
    )
  })

  it('rejects when the write throws', async () => {
    clipboard.readText.mockResolvedValue('old')
    clipboard.writeText.mockRejectedValue(new Error('write failed'))
    await expect(writeClipboardTextAndVerify('new')).rejects.toThrow('write failed')
  })
})
