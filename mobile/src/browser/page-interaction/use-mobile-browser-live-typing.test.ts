import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MobileBrowserPageInput, PageInputStep } from './use-mobile-browser-page-input-queue'
import { liveTypingSteps, useMobileBrowserLiveTyping } from './use-mobile-browser-live-typing'

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

// Chromium's Backspace: a whole emoji cluster, otherwise the last code point. Text is typed at the end.
function applyToPage(page: string, previous: string, next: string): string {
  let result = page
  for (const step of liveTypingSteps(previous, next)) {
    if ('text' in step) {
      result += step.text
    } else if ('key' in step) {
      const last = Array.from(graphemes.segment(result)).at(-1)?.segment ?? ''
      result = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(last)
        ? result.slice(0, result.length - last.length)
        : Array.from(result).slice(0, -1).join('')
    }
  }
  return result
}

describe('liveTypingSteps', () => {
  it('leaves the page holding exactly what the field holds, without touching text typed before', () => {
    const before = 'name: '
    const edits = [
      '',
      'h',
      'hi',
      'hi ',
      'hi 👍🏽',
      'hi 👍🏻',
      'hi ',
      'hi ❤️',
      'hi ❤',
      'hey ❤',
      'नमस्ते',
      'नम',
      'é',
      'e',
      '👨‍👩‍👧',
      '👨‍👩',
      '🇬🇭',
      ''
    ]
    for (let index = 1; index < edits.length; index += 1) {
      const previous = edits[index - 1]
      const next = edits[index]
      expect(applyToPage(before + previous, previous, next)).toBe(before + next)
    }
  })
})

describe('useMobileBrowserLiveTyping pasteText', () => {
  let tree: ReactTestRenderer | null = null

  afterEach(() => {
    const mounted = tree
    tree = null
    if (mounted) {
      act(() => mounted.unmount())
    }
  })

  function mountTyping(queueResult = true) {
    const queue = vi.fn<(steps: readonly PageInputStep[]) => Promise<boolean>>(
      async () => queueResult
    )
    const focus = vi.fn()
    const blur = vi.fn()
    const pageInput: MobileBrowserPageInput = {
      queue,
      onFocusMove: () => () => {}
    }
    let typing!: ReturnType<typeof useMobileBrowserLiveTyping>
    function Harness() {
      typing = useMobileBrowserLiveTyping({
        disabled: false,
        getKeyboardHeight: () => 0,
        reopenFocusedInputWhenKeyboardHidden: false,
        pageInput
      })
      return createElement('TextInput', typing.inputProps)
    }
    act(() => {
      tree = create(createElement(Harness), {
        createNodeMock: () => ({ focus, blur })
      })
    })
    const input = () => tree!.root.find((node) => node.type === 'TextInput')
    return {
      queue,
      focus,
      blur,
      input,
      get typing() {
        return typing
      }
    }
  }

  it('inserts multiline text via pageInput.queue even when unfocused', async () => {
    const h = mountTyping(true)
    expect(h.typing.focused).toBe(false)
    let delivered = false
    await act(async () => {
      delivered = await h.typing.pasteText('line 1\nline 2')
    })
    expect(delivered).toBe(true)
    expect(h.queue).toHaveBeenCalledTimes(1)
    expect(h.queue).toHaveBeenCalledWith([{ text: 'line 1\nline 2' }])
  })

  it('flushes uncommitted composing text before pasted text and resets mirror so next Backspace reaches the page', async () => {
    const h = mountTyping(true)
    act(() => {
      h.input().props.onFocus()
      h.input().props.onChange({ nativeEvent: { text: 'nihao', isComposing: true } })
    })
    expect(h.queue).not.toHaveBeenCalled()
    expect(h.input().props.value).toBe('nihao')

    let delivered = false
    await act(async () => {
      delivered = await h.typing.pasteText(' world')
    })
    expect(delivered).toBe(true)
    expect(h.queue).toHaveBeenCalledTimes(1)
    expect(h.queue).toHaveBeenCalledWith([{ text: 'nihao' }, { text: ' world' }])
    expect(h.input().props.value).toBe('')

    act(() => {
      h.input().props.onKeyPress({ nativeEvent: { key: 'Backspace' } })
    })
    expect(h.queue).toHaveBeenCalledTimes(2)
    expect(h.queue).toHaveBeenLastCalledWith([{ key: 'Backspace' }])
  })

  it('ignores empty string without calling pageInput.queue', async () => {
    const h = mountTyping(true)
    let delivered = false
    await act(async () => {
      delivered = await h.typing.pasteText('')
    })
    expect(delivered).toBe(true)
    expect(h.queue).not.toHaveBeenCalled()
  })

  it('blurs and resets mirror when pageInput.queue returns false', async () => {
    const h = mountTyping(false)
    act(() => {
      h.input().props.onFocus()
      h.input().props.onChange({ nativeEvent: { text: 'abc', isComposing: true } })
    })
    expect(h.input().props.value).toBe('abc')

    let delivered = true
    await act(async () => {
      delivered = await h.typing.pasteText('xyz')
    })
    expect(delivered).toBe(false)
    expect(h.blur).toHaveBeenCalledTimes(1)
    expect(h.input().props.value).toBe('')
  })
})
