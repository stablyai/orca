// @vitest-environment happy-dom
import { useLayoutEffect } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useBotTranscriptFollow } from './use-bot-transcript-follow'

afterEach(cleanup)

function sized(element: HTMLElement, height: number): void {
  Object.defineProperty(element, 'clientHeight', { configurable: true, value: height })
  Object.defineProperty(element, 'offsetHeight', { configurable: true, value: height })
}

it("lands a tall card's end above the page's end fade", () => {
  let scroller: HTMLDivElement | null = null
  function Page() {
    const follow = useBotTranscriptFollow({ itemCount: 1, isWorking: false, isVisible: true })
    useLayoutEffect(() => {
      const element = follow.scrollRef.current!
      const card = element.querySelector<HTMLElement>('[data-card]')!
      sized(element, 500)
      Object.defineProperty(element, 'scrollHeight', { configurable: true, value: 2000 })
      sized(card, 800)
      element.getBoundingClientRect = () => new DOMRect(0, 0, 400, 500)
      card.getBoundingClientRect = () => new DOMRect(0, 1000 - element.scrollTop, 400, 800)
      follow.scrollMessageToTop(card, 'end', 8)
      scroller = element
    }, [follow])
    return (
      <div
        ref={follow.scrollRef}
        style={{ '--native-chat-dock-fade': '24px' } as React.CSSProperties}
      >
        <div ref={follow.contentRef}>
          <div data-card />
        </div>
      </div>
    )
  }
  render(<Page />)
  // Card ends at 1800; the visible end above the 24px fade is scrollTop + 500 - 24.
  expect(scroller!.scrollTop).toBe(1800 - (500 - 24))
})
