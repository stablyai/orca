import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electronMock = vi.hoisted(() => ({
  clipboard: {
    writeText: vi.fn(),
    readText: vi.fn()
  }
}))

vi.mock('electron', () => electronMock)

import {
  CLIPBOARD_WRITE_VERIFICATION_FAILED_ERROR,
  writeClipboardTextAndVerify
} from './clipboard-text-write-verify'

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform })
}

describe('writeClipboardTextAndVerify', () => {
  beforeEach(() => {
    electronMock.clipboard.writeText.mockReset()
    electronMock.clipboard.readText.mockReset()
  })

  afterEach(() => {
    if (originalPlatform) {
      Object.defineProperty(process, 'platform', originalPlatform)
    }
  })

  it.each(['darwin', 'linux'] as const)(
    'skips the synchronous read-back on %s',
    async (platform) => {
      setPlatform(platform)
      electronMock.clipboard.readText.mockReturnValue('something else')

      await expect(writeClipboardTextAndVerify('hello')).resolves.toBeUndefined()

      expect(electronMock.clipboard.writeText).toHaveBeenCalledWith('hello')
      expect(electronMock.clipboard.readText).not.toHaveBeenCalled()
    }
  )

  it('keeps read-back verification on win32 and succeeds on exact match', async () => {
    setPlatform('win32')
    const text = 'line one\nline two\n'
    electronMock.clipboard.readText.mockReturnValue(text)

    await expect(writeClipboardTextAndVerify(text)).resolves.toBeUndefined()

    expect(electronMock.clipboard.writeText).toHaveBeenCalledWith(text)
    expect(electronMock.clipboard.readText).toHaveBeenCalledTimes(1)
  })

  it('throws on win32 when the clipboard does not round-trip the text', async () => {
    setPlatform('win32')
    electronMock.clipboard.readText.mockReturnValue('stale contents')

    await expect(writeClipboardTextAndVerify('new text')).rejects.toThrow(
      CLIPBOARD_WRITE_VERIFICATION_FAILED_ERROR
    )
  })
})
