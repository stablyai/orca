import { describe, expect, it } from 'vitest'
import { copyClipboardTextViaExecCommand } from './web-clipboard-copy-fallback'
import { createWebClipboardWriteSequence } from './web-clipboard-write-sequence'

describe('web clipboard write sequence', () => {
  it('counts a browser-native copy but not the execCommand fallback’s own copy event', () => {
    const page = new EventTarget()
    const sequence = createWebClipboardWriteSequence(page)
    const doc = {
      addEventListener: () => {},
      removeEventListener: () => {},
      // The fallback's execCommand fires a copy event that reaches the page's listeners.
      execCommand: () => page.dispatchEvent(new Event('copy'))
    } as unknown as Document
    copyClipboardTextViaExecCommand('text', doc)
    expect(sequence.snapshot().dispatched).toBe(0)
    page.dispatchEvent(new Event('copy'))
    page.dispatchEvent(new Event('cut'))
    expect(sequence.snapshot().dispatched).toBe(2)
  })
})
