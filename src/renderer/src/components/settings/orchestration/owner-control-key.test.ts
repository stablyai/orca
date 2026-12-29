import { afterEach, expect, it, vi } from 'vitest'
import { copyNewOwnerControlKey } from './owner-control-key'

afterEach(() => vi.unstubAllGlobals())

it('copies the key only as a secret, which Orca clears from the clipboard', async () => {
  const writeSecretClipboardText = vi.fn(async (_text: string) => ({ clearsLater: true }))
  const writeClipboardText = vi.fn()
  vi.stubGlobal('window', { api: { ui: { writeSecretClipboardText, writeClipboardText } } })
  const hash = await copyNewOwnerControlKey()
  expect(writeSecretClipboardText).toHaveBeenCalledWith(expect.stringMatching(/^[0-9a-f]{64}$/))
  expect(writeClipboardText).not.toHaveBeenCalled()
  expect(hash).toMatch(/^[0-9a-f]{64}$/)
  expect(hash).not.toBe(writeSecretClipboardText.mock.calls[0][0])
})
