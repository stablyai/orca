// @vitest-environment happy-dom
import { useRef } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useBotTranscriptReaderAnchor } from './use-bot-transcript-reader-anchor'

let resizeCallback: (() => void) | null = null

class FakeResizeObserver {
  constructor(callback: () => void) {
    resizeCallback = callback
  }
  observe(): void {}
  disconnect(): void {}
}

afterEach(() => {
  cleanup()
  resizeCallback = null
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function AnchorHarness({
  onScrollTo,
  recordRef
}: {
  onScrollTo: (offset: number) => void
  recordRef: { current: (() => void) | null }
}): React.JSX.Element {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const record = useBotTranscriptReaderAnchor({
    scrollRef,
    contentRef,
    readerAtEnd: () => false,
    scrollTo: onScrollTo
  })
  recordRef.current = record
  return (
    <div ref={scrollRef} data-testid="scroller">
      <div ref={contentRef} data-testid="content">
        <div data-testid="question-card">
          <div data-testid="question-body">Question options</div>
        </div>
        <div data-testid="next-comment">Follow-up comment</div>
      </div>
    </div>
  )
}

function rectList(rects: DOMRect[]): DOMRectList {
  return Object.assign(rects, {
    item: (index: number) => rects[index] ?? null
  })
}

it('ignores a held anchor node that collapses to display:none while still adjusting for visible shifts', () => {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  const scrollTo = vi.fn()
  const recordRef: { current: (() => void) | null } = { current: null }

  const { getByTestId } = render(<AnchorHarness onScrollTo={scrollTo} recordRef={recordRef} />)
  const scroller = getByTestId('scroller')
  const card = getByTestId('question-card')
  const body = getByTestId('question-body')
  const next = getByTestId('next-comment')

  Object.defineProperty(scroller, 'clientHeight', { value: 400, configurable: true })
  scroller.scrollTop = 200

  let bodyHidden = false
  let cardTop = -20
  let nextTop = 180
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function (
    this: HTMLElement
  ) {
    if (this === body && bodyHidden) {
      return rectList([])
    }
    return rectList([new DOMRect(0, 0, 300, 40)])
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    if (this === scroller) {
      return new DOMRect(0, 0, 320, 400)
    }
    if (this === card) {
      return new DOMRect(0, cardTop, 320, bodyHidden ? 60 : 200)
    }
    if (this === body) {
      return bodyHidden ? new DOMRect(0, 0, 0, 0) : new DOMRect(0, 68, 320, 110)
    }
    if (this === next) {
      return new DOMRect(0, nextTop, 320, 80)
    }
    return new DOMRect(0, 0, 320, 400)
  })

  // Record anchor while scrolled partway into question-card so topRow holds question-body at top=68.
  act(() => {
    recordRef.current?.()
  })

  // Folding the question card sets display:none on question-body (still isConnected, top=0, 0 rects).
  bodyHidden = true
  act(() => {
    resizeCallback?.()
  })
  expect(scrollTo).not.toHaveBeenCalled()

  // Subsequent visible anchor (next-comment) still compensates scrollTop when content above shifts it.
  cardTop = -80
  nextTop = 180
  act(() => {
    recordRef.current?.()
  })
  nextTop = 220
  act(() => {
    resizeCallback?.()
  })
  expect(scrollTo).toHaveBeenCalledWith(240)
})
