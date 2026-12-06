// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useNativeChatTranscriptWindow } from './use-native-chat-transcript-window'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'

/** A scroller whose offset a pane whose DOM moved drops without a scroll event. */
function createScroller(): HTMLDivElement {
  const element = document.createElement('div')
  document.body.appendChild(element)
  let scrollTop = 0
  Object.defineProperty(element, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = value
    }
  })
  Object.defineProperty(element, 'clientHeight', { configurable: true, get: () => 500 })
  Object.defineProperty(element, 'scrollHeight', { configurable: true, get: () => 5000 })
  return element
}

function createSlots(count: number): NativeChatTranscriptSlot[] {
  const slots = Array.from({ length: count }, (_, index) => ({
    kind: 'message',
    message: { id: `m${index}` },
    estimatedHeight: 48
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the window reads only the slot's kind, id and estimated height.
  return slots as unknown as NativeChatTranscriptSlot[]
}

async function nextFrame(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve())
    })
  })
}

afterEach(() => {
  cleanup()
})

it('puts the scroller back where the virtualizer still holds the reader', async () => {
  const element = createScroller()
  const scrollRef = { current: element }
  const slots = createSlots(20)
  const { rerender } = renderHook(
    ({ slots }: { slots: NativeChatTranscriptSlot[] }) =>
      useNativeChatTranscriptWindow({ scrollRef, slots, isVisible: true, revealIndex: -1 }),
    { initialProps: { slots } }
  )

  // The reader's offset reaches the virtualizer.
  act(() => {
    element.scrollTop = 2000
    element.dispatchEvent(new Event('scroll'))
  })

  // A pane whose DOM moved leaves the scroller with no offset and no scroll event.
  act(() => {
    element.scrollTop = 0
  })
  expect(element.scrollTop).toBe(0)

  // The layout that settles the moved pane is where the transcript repairs the offset.
  rerender({ slots })
  await nextFrame()

  expect(element.scrollTop).toBe(2000)
})

it('puts the scroller back when the pane settles without a scroll event', async () => {
  // The pane's size settles a frame after its DOM moved, and that is when the transcript can
  // tell that the offset is gone.
  const observers: ((entries: unknown[]) => void)[] = []
  class StubResizeObserver {
    constructor(callback: (entries: unknown[]) => void) {
      observers.push(callback)
    }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  vi.stubGlobal('ResizeObserver', StubResizeObserver)
  try {
    const element = createScroller()
    const scrollRef = { current: element }
    const slots = createSlots(20)
    renderHook(() =>
      useNativeChatTranscriptWindow({ scrollRef, slots, isVisible: true, revealIndex: -1 })
    )

    // The reader's offset reaches the virtualizer.
    act(() => {
      element.scrollTop = 2000
      element.dispatchEvent(new Event('scroll'))
    })

    // A pane whose DOM moved leaves the scroller with no offset and no scroll event.
    act(() => {
      element.scrollTop = 0
    })
    await nextFrame()
    expect(element.scrollTop).toBe(0)

    // The pane's size settles: the observer is the transcript's cue to repair the offset.
    // The transcript's observer is registered after the virtualizer's own, and firing only
    // that one keeps the repair on the resize path and not on a re-render's layout effect.
    expect(observers.length).toBeGreaterThan(0)
    const transcriptObserver = observers.at(-1)
    if (!transcriptObserver) {
      throw new Error('the transcript registered no resize observer')
    }
    act(() => {
      transcriptObserver([{ borderBoxSize: [{ inlineSize: 800, blockSize: 500 }] }])
    })
    await nextFrame()

    expect(element.scrollTop).toBe(2000)
  } finally {
    vi.unstubAllGlobals()
  }
})
