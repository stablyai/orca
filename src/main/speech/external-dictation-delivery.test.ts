import { describe, expect, it, vi } from 'vitest'
import { deliverDictationToExternalWindow } from './external-dictation-delivery'

function createMemoryClipboard(initial = '') {
  let value = initial
  return {
    readText: vi.fn(() => value),
    writeText: vi.fn((next: string) => {
      value = next
    }),
    get: () => value
  }
}

describe('deliverDictationToExternalWindow', () => {
  it('returns empty without touching the clipboard for blank text', async () => {
    const clipboard = createMemoryClipboard('existing')
    const result = await deliverDictationToExternalWindow('   ', { clipboard })
    expect(result).toEqual({ status: 'empty' })
    expect(clipboard.writeText).not.toHaveBeenCalled()
  })

  it('keeps dictated text on clipboard and notifies when paste is unavailable or fails', async () => {
    const clipboard = createMemoryClipboard('previous')
    const onFallbackNotify = vi.fn()

    const result = await deliverDictationToExternalWindow('hello world', {
      clipboard,
      pasteToActiveWindow: async () => false,
      onFallbackNotify
    })

    expect(result).toEqual({ status: 'clipboard-fallback' })
    expect(clipboard.get()).toBe('hello world')
    expect(onFallbackNotify).toHaveBeenCalledWith('hello world')
  })

  it('pastes and restores previous clipboard when unchanged', async () => {
    const clipboard = createMemoryClipboard('previous')
    let scheduled: (() => void) | undefined

    const result = await deliverDictationToExternalWindow('dictated text', {
      clipboard,
      pasteToActiveWindow: async () => true,
      restoreClipboard: true,
      schedule: (fn) => {
        scheduled = fn
      }
    })

    expect(result).toEqual({ status: 'pasted', restoredClipboard: true })
    expect(clipboard.get()).toBe('dictated text')
    expect(scheduled).toBeDefined()

    scheduled?.()
    expect(clipboard.get()).toBe('previous')
  })

  it('does not overwrite clipboard on restore if user copied new text', async () => {
    const clipboard = createMemoryClipboard('previous')
    let scheduled: (() => void) | undefined

    await deliverDictationToExternalWindow('dictated text', {
      clipboard,
      pasteToActiveWindow: async () => true,
      restoreClipboard: true,
      schedule: (fn) => {
        scheduled = fn
      }
    })

    clipboard.writeText('user copied this')
    scheduled?.()
    expect(clipboard.get()).toBe('user copied this')
  })

  it('invalidates earlier restore callbacks when a later delivery uses the same text', async () => {
    const clipboard = createMemoryClipboard('previous')
    let scheduled: (() => void) | undefined

    await deliverDictationToExternalWindow('same', {
      clipboard,
      pasteToActiveWindow: async () => true,
      restoreClipboard: true,
      schedule: (fn) => {
        scheduled = fn
      }
    })

    const fallbackResult = await deliverDictationToExternalWindow('same', {
      clipboard,
      pasteToActiveWindow: async () => false
    })
    expect(fallbackResult).toEqual({ status: 'clipboard-fallback' })

    scheduled?.()
    expect(clipboard.get()).toBe('same')
  })

  it('preserves non-text clipboard content without overwriting it', async () => {
    const clipboard = {
      ...createMemoryClipboard(''),
      availableFormats: vi.fn(() => ['image/png'])
    }
    const onFallbackNotify = vi.fn()

    const result = await deliverDictationToExternalWindow('dictated text', {
      clipboard,
      pasteToActiveWindow: async () => true,
      onFallbackNotify
    })

    expect(result).toEqual({ status: 'blocked-non-text' })
    expect(clipboard.writeText).not.toHaveBeenCalled()
    expect(onFallbackNotify).toHaveBeenCalledWith('dictated text')
  })

  it('allows ordinary rich-text clipboard copies containing text/html', async () => {
    const clipboard = {
      ...createMemoryClipboard('previous'),
      availableFormats: vi.fn(() => ['text/plain', 'text/html'])
    }

    const result = await deliverDictationToExternalWindow('dictated text', {
      clipboard,
      pasteToActiveWindow: async () => true
    })

    expect(result).toEqual({ status: 'pasted', restoredClipboard: false })
    expect(clipboard.writeText).toHaveBeenCalledWith('dictated text')
  })

  it('keeps the original clipboard snapshot across overlapping deliveries', async () => {
    const clipboard = createMemoryClipboard('original')
    const scheduled: (() => void)[] = []

    await deliverDictationToExternalWindow('first', {
      clipboard,
      pasteToActiveWindow: async () => true,
      restoreClipboard: true,
      schedule: (fn) => {
        scheduled.push(fn)
      }
    })
    await deliverDictationToExternalWindow('second', {
      clipboard,
      pasteToActiveWindow: async () => true,
      restoreClipboard: true,
      schedule: (fn) => {
        scheduled.push(fn)
      }
    })

    expect(scheduled).toHaveLength(2)
    scheduled[0]?.()
    expect(clipboard.get()).toBe('second')
    scheduled[1]?.()
    expect(clipboard.get()).toBe('original')
  })
})
