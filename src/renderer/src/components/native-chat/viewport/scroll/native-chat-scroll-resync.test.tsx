// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useNativeChatScrollResync } from './native-chat-scroll-resync'

type Scroller = {
  element: HTMLDivElement
  moveTo: (offset: number) => void
  setScrollHeight: (height: number) => void
}

const CLIENT_HEIGHT = 500

/** A scroller with a movable offset, as a pane whose DOM moved leaves it. */
function createScroller(offset: number, scrollHeight = 5000): Scroller {
  const element = document.createElement('div')
  document.body.appendChild(element)
  let scrollTop = offset
  let height = scrollHeight
  Object.defineProperty(element, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = value
    }
  })
  Object.defineProperty(element, 'clientHeight', { configurable: true, get: () => CLIENT_HEIGHT })
  Object.defineProperty(element, 'scrollHeight', { configurable: true, get: () => height })
  return {
    element,
    // The browser keeps a scroller inside its own range.
    moveTo: (value: number) => {
      scrollTop = Math.min(value, Math.max(0, height - CLIENT_HEIGHT))
    },
    setScrollHeight: (value: number) => {
      height = value
    }
  }
}

function renderResync({
  scroller,
  virtualOffset,
  hasPendingProgrammaticScroll = () => false
}: {
  scroller: Scroller
  virtualOffset: { current: number | null }
  hasPendingProgrammaticScroll?: (offset: number) => boolean
}) {
  return renderHook(() =>
    useNativeChatScrollResync({
      scrollRef: { current: scroller.element },
      isVisible: true,
      isAlignPending: () => false,
      readVirtualOffset: () => virtualOffset.current,
      hasPendingProgrammaticScroll,
      restoreScrollOffset: (offset: number) => {
        scroller.moveTo(offset)
      }
    })
  )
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
  const scroller = createScroller(0)
  const virtualOffset = { current: 4000 }
  const { result } = renderResync({ scroller, virtualOffset })

  act(() => {
    result.current()
  })
  await nextFrame()

  expect(scroller.element.scrollTop).toBe(4000)
})

it('leaves a reader scroll that reached the virtualizer alone', async () => {
  const scroller = createScroller(1200)
  const virtualOffset = { current: 4000 }
  const { result } = renderResync({ scroller, virtualOffset })

  act(() => {
    result.current()
  })
  // The reader's scroll event lands before the frame, as the browser dispatches it.
  virtualOffset.current = 1200
  await nextFrame()

  expect(scroller.element.scrollTop).toBe(1200)
})

it('leaves an application write that is still owed a scroll event alone', async () => {
  const scroller = createScroller(0)
  const virtualOffset = { current: 4000 }
  const { result } = renderResync({
    scroller,
    virtualOffset,
    hasPendingProgrammaticScroll: (offset) => offset === 0
  })

  act(() => {
    result.current()
  })
  await nextFrame()

  expect(scroller.element.scrollTop).toBe(0)
})

it('restores the retained target once a clamped landing can reach it', async () => {
  // The pane's content is too short for the offset the virtualizer holds.
  const scroller = createScroller(0, 1000)
  const virtualOffset = { current: 4000 }
  const { result } = renderResync({ scroller, virtualOffset })

  act(() => {
    result.current()
  })
  await nextFrame()

  // The restore lands at the scroll maximum, and the virtualizer adopts that landing.
  expect(scroller.element.scrollTop).toBe(500)
  virtualOffset.current = 500

  // The content grows and the scroller can reach the reader's offset now.
  scroller.setScrollHeight(5000)
  act(() => {
    result.current()
  })
  await nextFrame()

  expect(scroller.element.scrollTop).toBe(4000)
})

it('drops a retained target the reader has scrolled past', async () => {
  const scroller = createScroller(0, 1000)
  const virtualOffset = { current: 4000 }
  const { result } = renderResync({ scroller, virtualOffset })

  act(() => {
    result.current()
  })
  await nextFrame()
  expect(scroller.element.scrollTop).toBe(500)
  virtualOffset.current = 500

  // The content grows and the reader scrolls on from the clamped landing.
  scroller.setScrollHeight(5000)
  act(() => {
    scroller.moveTo(800)
  })
  virtualOffset.current = 800
  act(() => {
    result.current()
  })
  await nextFrame()

  expect(scroller.element.scrollTop).toBe(800)
})

it('retries a restore that could not move the scroller once the scroll range grows', async () => {
  // A pane with no content yet has no scroll range to move within.
  const scroller = createScroller(0, 500)
  const virtualOffset = { current: 4000 }
  const { result } = renderResync({ scroller, virtualOffset })

  act(() => {
    result.current()
  })
  await nextFrame()

  expect(scroller.element.scrollTop).toBe(0)

  // The pane's content settles and the scroller can reach the offset now.
  scroller.setScrollHeight(5000)
  act(() => {
    result.current()
  })
  await nextFrame()

  expect(scroller.element.scrollTop).toBe(4000)
})
