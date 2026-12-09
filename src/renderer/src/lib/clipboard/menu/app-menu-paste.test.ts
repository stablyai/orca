// @vitest-environment happy-dom

import { expect, it, vi } from 'vitest'
import { handleAppMenuPasteRequest } from './app-menu-paste'

it('leaves small text to the native paste so Chromium records it for undo', async () => {
  const textarea = document.createElement('textarea')
  textarea.value = 'typed text'
  document.body.appendChild(textarea)
  textarea.focus()
  const performNativePaste = vi.fn()

  const result = await handleAppMenuPasteRequest({
    readClipboardText: async () => 'pasted',
    performNativePaste,
    dispatchOwnedPasteEvent: () => false
  })

  expect(result).toEqual({ status: 'native-fallback', reason: 'small-text' })
  expect(textarea.value).toBe('typed text')
  expect(performNativePaste).toHaveBeenCalledWith({ mode: 'paste' })
})
