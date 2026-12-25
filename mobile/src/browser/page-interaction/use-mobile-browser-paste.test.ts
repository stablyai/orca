import { createElement, useLayoutEffect, useRef } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { CLIPBOARD_TEXT_WRITE_MAX_BYTES } from '../../../../src/shared/clipboard/clipboard-text'
import type { ClipboardReader } from '../../platform/clipboard/clipboard'
import { hookMount } from '../../test-support/rpc-recording/react-mounting/hook-mount'
import { useMobileBrowserLiveTyping } from './use-mobile-browser-live-typing'
import { useMobileBrowserPageInputQueue } from './use-mobile-browser-page-input-queue'
import { useMobileBrowserPaste } from './use-mobile-browser-paste'

const triggerError = vi.fn()

vi.mock('../../platform/haptics/haptics', () => ({
  triggerError: () => triggerError()
}))

function createReader(readText: () => Promise<string>): ClipboardReader {
  return {
    readText,
    readImage: vi.fn(async () => null),
    contents: vi.fn(async () => ({ text: true, image: false }))
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('useMobileBrowserPaste', () => {
  beforeEach(() => {
    triggerError.mockClear()
  })

  function mountPaste(options: {
    disabled?: boolean
    destinationKey?: string
    expectedUrl?: string
    loading?: boolean
    readText?: () => Promise<string>
    pasteText?: (
      text: string,
      pasteOptions?: { shouldSend?: () => boolean; expectUrl?: string }
    ) => Promise<boolean>
    pruneStaleSteps?: () => void
  }) {
    let disabled = options.disabled ?? false
    let destinationKey = options.destinationKey ?? 'page-1\u0000https://example.com'
    let expectedUrl = options.expectedUrl ?? 'https://example.com'
    let loading = options.loading ?? false
    const focusListeners = new Set<() => void>()
    const onFocusMove = (listener: () => void) => {
      focusListeners.add(listener)
      return () => {
        focusListeners.delete(listener)
      }
    }
    const readText = vi.fn(options.readText ?? (async () => 'hello'))
    const pasteText = vi.fn(options.pasteText ?? (async () => true))
    const pruneStaleSteps = vi.fn(options.pruneStaleSteps ?? (() => {}))
    const onToast = vi.fn<(message: string, durationMs?: number) => void>()
    const clipboard = createReader(readText)
    let result!: { paste: () => Promise<void>; invalidate: () => void }
    const hook = hookMount(() => {
      result = useMobileBrowserPaste({
        disabled,
        destinationKey,
        expectedUrl,
        loading,
        onFocusMove,
        pruneStaleSteps,
        pasteText,
        onToast,
        clipboard
      })
    })
    hook.mount()
    onTestFinished(() => hook.unmount())
    return {
      readText,
      pasteText,
      pruneStaleSteps,
      onToast,
      setDisabled(next: boolean) {
        disabled = next
        hook.update()
      },
      setDestinationKey(next: string) {
        destinationKey = next
        hook.update()
      },
      setExpectedUrl(next: string) {
        expectedUrl = next
        hook.update()
      },
      setLoading(next: boolean) {
        loading = next
        hook.update()
      },
      fireFocusMove() {
        for (const listener of focusListeners) {
          listener()
        }
      },
      update: hook.update,
      unmount: hook.unmount,
      get paste() {
        return result.paste
      },
      get invalidate() {
        return result.invalidate
      }
    }
  }

  it('never reads clipboard on mount or re-render', () => {
    const h = mountPaste({})
    h.update()
    expect(h.readText).not.toHaveBeenCalled()
    expect(h.pasteText).not.toHaveBeenCalled()
  })

  it('reads clipboard and calls pasteText when invoked', async () => {
    const h = mountPaste({ readText: async () => 'pasted value' })
    await act(async () => {
      await h.paste()
    })
    expect(h.readText).toHaveBeenCalledTimes(1)
    expect(h.pasteText).toHaveBeenCalledWith('pasted value', {
      shouldSend: expect.any(Function),
      expectUrl: 'https://example.com'
    })
    expect(h.onToast).not.toHaveBeenCalled()
    expect(triggerError).not.toHaveBeenCalled()
  })

  it('shows Clipboard is empty toast for empty text without calling pasteText', async () => {
    const h = mountPaste({ readText: async () => '' })
    await act(async () => {
      await h.paste()
    })
    expect(h.pasteText).not.toHaveBeenCalled()
    expect(triggerError).not.toHaveBeenCalled()
    expect(h.onToast).toHaveBeenCalledWith('Clipboard is empty', 1500)
  })

  it('handles generic clipboard read rejection with error haptic and toast', async () => {
    const h = mountPaste({
      readText: async () => {
        throw new Error('denied')
      }
    })
    await act(async () => {
      await h.paste()
    })
    expect(h.pasteText).not.toHaveBeenCalled()
    expect(triggerError).toHaveBeenCalledTimes(1)
    expect(h.onToast).toHaveBeenCalledWith("Couldn't read the clipboard", 1500)
  })

  it('handles reply-too-large rejection with pasteTooLarge toast and error haptic', async () => {
    const h = mountPaste({
      readText: async () => {
        throw Object.assign(new Error('reply exceeded limit'), { reason: 'reply-too-large' })
      }
    })
    await act(async () => {
      await h.paste()
    })
    expect(h.pasteText).not.toHaveBeenCalled()
    expect(triggerError).toHaveBeenCalledTimes(1)
    expect(h.onToast).toHaveBeenCalledWith('Paste is too large.', 1500)
  })

  it('rejects text exceeding CLIPBOARD_TEXT_WRITE_MAX_BYTES without calling pasteText', async () => {
    const oversized = 'a'.repeat(CLIPBOARD_TEXT_WRITE_MAX_BYTES + 1)
    const h = mountPaste({ readText: async () => oversized })
    await act(async () => {
      await h.paste()
    })
    expect(h.pasteText).not.toHaveBeenCalled()
    expect(triggerError).toHaveBeenCalledTimes(1)
    expect(h.onToast).toHaveBeenCalledWith('Paste is too large.', 1500)
  })

  it('drops concurrent double-taps while a paste is in flight', async () => {
    const pending = deferred<string>()
    const h = mountPaste({ readText: () => pending.promise })
    let first!: Promise<void>
    let second!: Promise<void>
    await act(async () => {
      first = h.paste()
      second = h.paste()
      await second
    })
    expect(h.readText).toHaveBeenCalledTimes(1)
    await act(async () => {
      pending.resolve('once')
      await first
    })
    expect(h.pasteText).toHaveBeenCalledTimes(1)
    expect(h.pasteText).toHaveBeenCalledWith('once', {
      shouldSend: expect.any(Function),
      expectUrl: 'https://example.com'
    })
  })

  it('ignores paste when disabled', async () => {
    const h = mountPaste({ disabled: true })
    await act(async () => {
      await h.paste()
    })
    expect(h.readText).not.toHaveBeenCalled()
    expect(h.pasteText).not.toHaveBeenCalled()
  })

  it('ignores clipboard result when unmounted mid-read', async () => {
    const pending = deferred<string>()
    const h = mountPaste({ readText: () => pending.promise })
    let task!: Promise<void>
    await act(async () => {
      task = h.paste()
    })
    await h.unmount()
    await act(async () => {
      pending.resolve('late')
      await task
    })
    expect(h.pasteText).not.toHaveBeenCalled()
    expect(h.onToast).not.toHaveBeenCalled()
    expect(triggerError).not.toHaveBeenCalled()
  })

  it('ignores clipboard result when disabled mid-read', async () => {
    const pending = deferred<string>()
    const h = mountPaste({ readText: () => pending.promise })
    let task!: Promise<void>
    await act(async () => {
      task = h.paste()
    })
    h.setDisabled(true)
    await act(async () => {
      pending.resolve('late')
      await task
    })
    expect(h.pasteText).not.toHaveBeenCalled()
    expect(h.onToast).not.toHaveBeenCalled()
  })

  it('silently cancels deferred paste when destinationKey changes mid-read', async () => {
    const pending = deferred<string>()
    const h = mountPaste({ readText: () => pending.promise })
    let task!: Promise<void>
    await act(async () => {
      task = h.paste()
    })
    h.setDestinationKey('page-2\u0000https://other.example')
    await act(async () => {
      pending.resolve('secret')
      await task
    })
    expect(h.pasteText).not.toHaveBeenCalled()
    expect(h.onToast).not.toHaveBeenCalled()
    expect(triggerError).not.toHaveBeenCalled()
  })

  it('silently cancels deferred paste when onFocusMove fires mid-read', async () => {
    const pending = deferred<string>()
    const h = mountPaste({ readText: () => pending.promise })
    let task!: Promise<void>
    await act(async () => {
      task = h.paste()
    })
    h.fireFocusMove()
    await act(async () => {
      pending.resolve('secret')
      await task
    })
    expect(h.pasteText).not.toHaveBeenCalled()
    expect(h.onToast).not.toHaveBeenCalled()
    expect(triggerError).not.toHaveBeenCalled()
  })

  it('silently cancels deferred paste when loading transitions false -> true mid-read', async () => {
    const pending = deferred<string>()
    const h = mountPaste({ loading: false, readText: () => pending.promise })
    let task!: Promise<void>
    await act(async () => {
      task = h.paste()
    })
    h.setLoading(true)
    await act(async () => {
      pending.resolve('secret')
      await task
    })
    expect(h.pasteText).not.toHaveBeenCalled()
    expect(h.onToast).not.toHaveBeenCalled()
    expect(triggerError).not.toHaveBeenCalled()
  })

  it('allows deferred paste to finish when loading transitions true -> false mid-read', async () => {
    const pending = deferred<string>()
    const h = mountPaste({ loading: true, readText: () => pending.promise })
    let task!: Promise<void>
    await act(async () => {
      task = h.paste()
    })
    h.setLoading(false)
    await act(async () => {
      pending.resolve('still-valid')
      await task
    })
    expect(h.pasteText).toHaveBeenCalledTimes(1)
    expect(h.pasteText).toHaveBeenCalledWith('still-valid', {
      shouldSend: expect.any(Function),
      expectUrl: 'https://example.com'
    })
    expect(h.onToast).not.toHaveBeenCalled()
    expect(triggerError).not.toHaveBeenCalled()
  })

  it('silently cancels deferred paste when invalidate is called mid-read', async () => {
    const pending = deferred<string>()
    const h = mountPaste({ readText: () => pending.promise })
    let task!: Promise<void>
    await act(async () => {
      task = h.paste()
    })
    h.invalidate()
    await act(async () => {
      pending.resolve('secret')
      await task
    })
    expect(h.pasteText).not.toHaveBeenCalled()
    expect(h.onToast).not.toHaveBeenCalled()
    expect(triggerError).not.toHaveBeenCalled()
  })

  it('emits zero error haptic and zero toast when disabled mid-read and readText rejects', async () => {
    const pending = deferred<string>()
    const h = mountPaste({ readText: () => pending.promise })
    let task!: Promise<void>
    await act(async () => {
      task = h.paste()
    })
    h.setDisabled(true)
    await act(async () => {
      pending.reject(new Error('denied'))
      await task
    })
    expect(h.pasteText).not.toHaveBeenCalled()
    expect(h.onToast).not.toHaveBeenCalled()
    expect(triggerError).not.toHaveBeenCalled()
  })

  it('captures expectedUrl at tap time and passes shouldSend + expectUrl to pasteText', async () => {
    const h = mountPaste({
      expectedUrl: 'https://example.com/form?step=1',
      readText: async () => 'captured'
    })
    await act(async () => {
      await h.paste()
    })
    expect(h.pasteText).toHaveBeenCalledWith('captured', {
      shouldSend: expect.any(Function),
      expectUrl: 'https://example.com/form?step=1'
    })
    const options = h.pasteText.mock.calls[0]?.[1]
    expect(options?.shouldSend?.()).toBe(true)
  })

  it.each([
    {
      label: 'destinationKey changes',
      trigger: (h: ReturnType<typeof mountPaste>) =>
        h.setDestinationKey('page-2\u0000https://other.example')
    },
    {
      label: 'onFocusMove fires',
      trigger: (h: ReturnType<typeof mountPaste>) => h.fireFocusMove()
    },
    {
      label: 'loading transitions false -> true',
      trigger: (h: ReturnType<typeof mountPaste>) => h.setLoading(true)
    },
    {
      label: 'disabled transitions false -> true',
      trigger: (h: ReturnType<typeof mountPaste>) => h.setDisabled(true)
    },
    {
      label: 'invalidate is called',
      trigger: (h: ReturnType<typeof mountPaste>) => h.invalidate()
    }
  ])(
    'calls pruneStaleSteps and flips shouldSend to false after pasteText queues when $label',
    async ({ trigger }) => {
      const pastePending = deferred<boolean>()
      let capturedShouldSend: (() => boolean) | undefined
      const h = mountPaste({
        loading: false,
        readText: async () => 'queued-secret',
        pasteText: async (_text, options) => {
          capturedShouldSend = options?.shouldSend
          return pastePending.promise
        }
      })

      let task!: Promise<void>
      await act(async () => {
        task = h.paste()
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(capturedShouldSend?.()).toBe(true)
      expect(h.pruneStaleSteps).not.toHaveBeenCalled()

      trigger(h)

      expect(h.pruneStaleSteps).toHaveBeenCalledTimes(1)
      expect(capturedShouldSend?.()).toBe(false)

      await act(async () => {
        pastePending.resolve(false)
        await task
      })
    }
  )

  it('native Return via onKeyCommit cancels a pending clipboard read and prunes an already-queued paste step', async () => {
    let tree: ReactTestRenderer | null = null
    onTestFinished(() => {
      if (tree) {
        act(() => tree?.unmount())
        tree = null
      }
    })
    const sentTexts: Array<{ text: string; expectUrl?: string }> = []
    const sentKeys: string[] = []
    let blockFirstSend: ReturnType<typeof deferred<boolean>> | null = null
    const sendText = vi.fn(async (text: string, options?: { expectUrl?: string }) => {
      sentTexts.push({ text, expectUrl: options?.expectUrl })
      if (blockFirstSend) {
        const current = blockFirstSend
        blockFirstSend = null
        return current.promise
      }
      return true
    })
    const sendKeypress = vi.fn(async (key: string) => {
      sentKeys.push(key)
      return true
    })
    const readPending = deferred<string>()
    let readTextImpl: () => Promise<string> = () => readPending.promise
    const clipboard = createReader(() => readTextImpl())
    const mountedRef = { current: true }
    const blur = vi.fn()
    let typing!: ReturnType<typeof useMobileBrowserLiveTyping>
    let browserPaste!: ReturnType<typeof useMobileBrowserPaste>

    function IntegratedHarness() {
      const pageInput = useMobileBrowserPageInputQueue({ sendText, sendKeypress, mountedRef })
      const onKeyCommitRef = useRef<() => void>(() => {})
      typing = useMobileBrowserLiveTyping({
        disabled: false,
        getKeyboardHeight: () => 0,
        reopenFocusedInputWhenKeyboardHidden: false,
        pageInput,
        onKeyCommit: () => onKeyCommitRef.current()
      })
      browserPaste = useMobileBrowserPaste({
        disabled: false,
        destinationKey: 'page-1\u0000https://example.com/form',
        expectedUrl: 'https://example.com/form',
        loading: false,
        onFocusMove: pageInput.onFocusMove,
        pruneStaleSteps: pageInput.pruneStaleSteps,
        pasteText: typing.pasteText,
        onToast: vi.fn(),
        clipboard
      })
      useLayoutEffect(() => {
        onKeyCommitRef.current = browserPaste.invalidate
      }, [browserPaste.invalidate])
      return createElement('TextInput', typing.inputProps)
    }

    act(() => {
      tree = create(createElement(IntegratedHarness), {
        createNodeMock: () => ({ focus: vi.fn(), blur })
      })
    })
    const input = () => tree!.root.find((node) => node.type === 'TextInput')

    // Case 1: Native Return while clipboard read is still pending cancels paste before queuing.
    let pendingPaste!: Promise<void>
    await act(async () => {
      pendingPaste = browserPaste.paste()
    })
    await act(async () => {
      input().props.onSubmitEditing()
      readPending.resolve('secret-before-enter')
      await pendingPaste
    })
    expect(sentTexts).toEqual([])
    expect(sentKeys).toEqual(['Enter'])

    // Case 2: Native Return while paste is already queued behind an in-flight typing RPC prunes it.
    blockFirstSend = deferred<boolean>()
    const firstSendGate = blockFirstSend
    readTextImpl = async () => 'queued-secret'
    let queuedPaste!: Promise<void>
    await act(async () => {
      input().props.onFocus()
      input().props.onChange({ nativeEvent: { text: 'a', isComposing: false } })
      queuedPaste = browserPaste.paste()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(sentTexts).toEqual([{ text: 'a', expectUrl: undefined }])

    await act(async () => {
      input().props.onSubmitEditing()
      firstSendGate.resolve(true)
      await queuedPaste
    })
    expect(sentTexts).toEqual([{ text: 'a', expectUrl: undefined }])
    expect(sentKeys).toEqual(['Enter', 'Enter'])
    expect(blur).not.toHaveBeenCalled()
  })
})
