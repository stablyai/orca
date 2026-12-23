import { afterEach, expect, it, vi } from 'vitest'

const { clipboard } = vi.hoisted(() => ({
  clipboard: { writeText: vi.fn(async () => {}), readText: vi.fn(async () => '') }
}))
vi.mock('electron', () => ({ clipboard }))

import { writeClipboardTextAndVerify } from './clipboard-text-write-verify'

afterEach(() => {
  vi.unstubAllGlobals()
})

// #58572: a macOS read-back runs on main and can wait on a Universal Clipboard fetch.
it('writes terminal text on macOS without reading the clipboard back', async () => {
  vi.stubGlobal('process', { ...process, platform: 'darwin' })

  await writeClipboardTextAndVerify('copied')

  expect(clipboard.writeText).toHaveBeenCalledTimes(1)
  expect(clipboard.readText).toHaveBeenCalledTimes(0)
})
