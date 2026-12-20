import { act } from 'react-test-renderer'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  CLIPBOARD_TEXT_WRITE_MAX_BYTES,
  isClipboardTextByteLengthOverLimit
} from '../../../../src/shared/clipboard/clipboard-text'
import { hookMount } from '../../test-support/rpc-recording/react-mounting/hook-mount'
import {
  useMobileBrowserPageInputQueue,
  type MobileBrowserPageInput
} from './use-mobile-browser-page-input-queue'

describe('useMobileBrowserPageInputQueue', () => {
  function mountQueue() {
    const sent: string[] = []
    const sendText = vi.fn(async (text: string) => {
      sent.push(text)
      return !isClipboardTextByteLengthOverLimit(text, CLIPBOARD_TEXT_WRITE_MAX_BYTES)
    })
    const sendKeypress = vi.fn(async () => true)
    const mountedRef = { current: true }
    let pageInput!: MobileBrowserPageInput
    const hook = hookMount(() => {
      pageInput = useMobileBrowserPageInputQueue({ sendText, sendKeypress, mountedRef })
    })
    hook.mount()
    onTestFinished(() => hook.unmount())
    return {
      sent,
      sendText,
      sendKeypress,
      get pageInput() {
        return pageInput
      }
    }
  }

  it('coalesces small adjacent text steps into a single sendText call', async () => {
    const h = mountQueue()
    let delivered = false
    await act(async () => {
      delivered = await h.pageInput.queue([{ text: 'a' }, { text: 'b' }])
    })
    expect(delivered).toBe(true)
    expect(h.sent).toEqual(['ab'])
  })

  it('does not coalesce composing text with a CLIPBOARD_TEXT_WRITE_MAX_BYTES ASCII paste', async () => {
    const h = mountQueue()
    const maxAsciiPaste = 'a'.repeat(CLIPBOARD_TEXT_WRITE_MAX_BYTES)
    let delivered = false
    await act(async () => {
      delivered = await h.pageInput.queue([{ text: 'nihao' }, { text: maxAsciiPaste }])
    })
    expect(delivered).toBe(true)
    expect(h.sent).toHaveLength(2)
    expect(h.sent[0]).toBe('nihao')
    expect(h.sent[1]).toBe(maxAsciiPaste)
  })

  it('does not coalesce a near-limit multi-byte CJK paste with trailing text', async () => {
    const h = mountQueue()
    const nearLimitCjk = '你'.repeat(5_592_405)
    let delivered = false
    await act(async () => {
      delivered = await h.pageInput.queue([{ text: nearLimitCjk }, { text: 'a' }])
    })
    expect(delivered).toBe(true)
    expect(h.sent).toHaveLength(2)
    expect(h.sent[0]).toBe(nearLimitCjk)
    expect(h.sent[1]).toBe('a')
  })
})
