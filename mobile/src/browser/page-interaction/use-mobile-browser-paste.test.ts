import { act } from 'react-test-renderer'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { CLIPBOARD_TEXT_WRITE_MAX_BYTES } from '../../../../src/shared/clipboard/clipboard-text'
import type { ClipboardReader } from '../../platform/clipboard/clipboard'
import { hookMount } from '../../test-support/rpc-recording/react-mounting/hook-mount'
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
    loading?: boolean
    readText?: () => Promise<string>
    pasteText?: (text: string) => Promise<boolean>
  }) {
    let disabled = options.disabled ?? false
    let destinationKey = options.destinationKey ?? 'page-1\u0000https://example.com'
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
    const onToast = vi.fn<(message: string, durationMs?: number) => void>()
    const clipboard = createReader(readText)
    let result!: { paste: () => Promise<void>; invalidate: () => void }
    const hook = hookMount(() => {
      result = useMobileBrowserPaste({
        disabled,
        destinationKey,
        loading,
        onFocusMove,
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
      onToast,
      setDisabled(next: boolean) {
        disabled = next
        hook.update()
      },
      setDestinationKey(next: string) {
        destinationKey = next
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
    expect(h.pasteText).toHaveBeenCalledWith('pasted value')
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
    expect(h.pasteText).toHaveBeenCalledWith('once')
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
    expect(h.pasteText).toHaveBeenCalledWith('still-valid')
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
})
