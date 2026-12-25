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

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

describe('useMobileBrowserPageInputQueue', () => {
  function mountQueue(
    customSendText?: (text: string, options?: { expectUrl?: string }) => Promise<boolean>
  ) {
    const sent: string[] = []
    const sentCalls: Array<{ text: string; options?: { expectUrl?: string } }> = []
    const sendText = vi.fn(async (text: string, options?: { expectUrl?: string }) => {
      sent.push(text)
      sentCalls.push({ text, options })
      if (customSendText) {
        return customSendText(text, options)
      }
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
      sentCalls,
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

  it('does not coalesce guarded text steps with adjacent ordinary text and forwards expectUrl', async () => {
    const h = mountQueue()
    const shouldSend = () => true
    let delivered = false
    await act(async () => {
      delivered = await h.pageInput.queue([
        { text: 'before' },
        { text: 'pasted', shouldSend, expectUrl: 'https://example.com/form' },
        { text: 'after' }
      ])
    })
    expect(delivered).toBe(true)
    expect(h.sentCalls).toEqual([
      { text: 'before', options: undefined },
      { text: 'pasted', options: { expectUrl: 'https://example.com/form' } },
      { text: 'after', options: undefined }
    ])
  })

  it('pruneStaleSteps immediately settles and removes stale paste steps without dropping newer typing', async () => {
    const firstRpc = deferred<boolean>()
    let callCount = 0
    const h = mountQueue(async () => {
      callCount += 1
      if (callCount === 1) {
        return firstRpc.promise
      }
      return true
    })
    let allowPaste = true
    let firstDone!: Promise<boolean>
    let pasteDone!: Promise<boolean>
    let newerDone!: Promise<boolean>
    let pasteResolved: boolean | undefined

    await act(async () => {
      firstDone = h.pageInput.queue([{ text: 'first' }])
      pasteDone = h.pageInput.queue([
        { text: 'secret', shouldSend: () => allowPaste, expectUrl: 'https://example.com/a' }
      ])
      void pasteDone.then((value) => {
        pasteResolved = value
      })
      newerDone = h.pageInput.queue([{ text: 'new-field' }])
      allowPaste = false
      h.pageInput.pruneStaleSteps()
      await Promise.resolve()
    })

    // Pruned immediately before firstRpc even finishes.
    expect(pasteResolved).toBe(false)
    expect(h.sent).toEqual(['first'])

    let results: [boolean, boolean, boolean] = [false, true, false]
    await act(async () => {
      firstRpc.resolve(true)
      results = await Promise.all([firstDone, pasteDone, newerDone])
    })
    expect(results).toEqual([true, false, true])
    expect(h.sent).toEqual(['first', 'new-field'])
  })

  it('pumpPageInput re-checks shouldSend before sendText even without pruneStaleSteps', async () => {
    const firstRpc = deferred<boolean>()
    let callCount = 0
    const h = mountQueue(async () => {
      callCount += 1
      if (callCount === 1) {
        return firstRpc.promise
      }
      return true
    })
    let allowPaste = true
    let firstDone!: Promise<boolean>
    let pasteDone!: Promise<boolean>
    let newerDone!: Promise<boolean>

    await act(async () => {
      firstDone = h.pageInput.queue([{ text: 'first' }])
      pasteDone = h.pageInput.queue([
        { text: 'secret', shouldSend: () => allowPaste, expectUrl: 'https://example.com/a' }
      ])
      newerDone = h.pageInput.queue([{ text: 'after-nav' }])
      allowPaste = false
      firstRpc.resolve(true)
    })

    const results = await Promise.all([firstDone, pasteDone, newerDone])
    expect(results).toEqual([true, false, true])
    expect(h.sent).toEqual(['first', 'after-nav'])
  })
})
