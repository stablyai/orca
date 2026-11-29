// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useNativeChatScrollResync } from './native-chat-scroll-resync'

type Scroller = {
  element: HTMLDivElement
  moveTo: (offset: number) => void
}

/** A scroller with a movable offset, as a pane whose DOM moved leaves it. */
function createScroller(offset: number): Scroller {
  const element = document.createElement('div')
  document.body.appendChild(element)
  let scrollTop = offset
  Object.defineProperty(element, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = value
    }
  })
  Object.defineProperty(element, 'clientHeight', { configurable: true, get: () => 500 })
  Object.defineProperty(element, 'scrollHeight', { configurable: true, get: () => 5000 })
  return {
    element,
    moveTo: (value: number) => {
      scrollTop = value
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
