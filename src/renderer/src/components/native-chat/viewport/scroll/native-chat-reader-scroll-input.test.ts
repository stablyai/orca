// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { readNativeChatVisualFrameMessage } from '../../../../../../shared/native-chat/visuals/native-chat-visual-shell'
import { useNativeChatReaderScrollInput } from './native-chat-reader-scroll-input'

function transcriptAt(scrollTop: number): HTMLDivElement {
  const element = document.createElement('div')
  Object.defineProperties(element, {
    scrollTop: { value: scrollTop },
    scrollHeight: { value: 3000 },
    clientHeight: { value: 500 }
  })
  return element
}

function forwardedInput(scrollTop: number) {
  const callbacks = {
    onReaderScroll: vi.fn(),
    onTakeScroll: vi.fn(),
    onLeaveEnd: vi.fn(),
    onScrollGesture: vi.fn(),
    onReaderAct: vi.fn()
  }
  const scrollRef = { current: transcriptAt(scrollTop) }
  const { result } = renderHook(() => useNativeChatReaderScrollInput(scrollRef, callbacks))
  return { callbacks, forward: result.current.forwardedGesture }
}

it('reads a press inside a visual as its own reader input', () => {
  expect(
    readNativeChatVisualFrameMessage(
      { channel: 'c', type: 'orca-visual-reader-scroll', input: 'press' },
      'c'
    )
  ).toEqual({ kind: 'reader-scroll', input: 'press' })
})

// Why: a press in a visual's frame never reaches the transcript's handlers, so a chat still following
// its end would be pulled to the end by the next row while the reader selects text in the visual.
it('lets a press forwarded from a visual leave the end like a press on chat text', () => {
  const { callbacks, forward } = forwardedInput(1000)
  forward({ kind: 'content-press' })
  expect(callbacks.onReaderAct).toHaveBeenCalledOnce()
  expect(callbacks.onLeaveEnd).toHaveBeenCalledOnce()
  expect(callbacks.onScrollGesture).not.toHaveBeenCalled()
  // A press does not scroll, so it starts no scroll takeover.
  expect(callbacks.onReaderScroll).not.toHaveBeenCalled()
  expect(callbacks.onTakeScroll).not.toHaveBeenCalled()
})

it('keeps following when the press lands with the chat at its end', () => {
  const { callbacks, forward } = forwardedInput(2500)
  forward({ kind: 'content-press' })
  expect(callbacks.onReaderAct).toHaveBeenCalledOnce()
  expect(callbacks.onLeaveEnd).not.toHaveBeenCalled()
  expect(callbacks.onScrollGesture).toHaveBeenCalledWith({ kind: 'content-press' })
})
