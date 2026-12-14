// @vitest-environment happy-dom

import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import { BotGroupMessageList } from './BotGroupMessageList'
import { BotGroupTranscriptRows } from './bot-group-transcript-rows'

class TestResizeObserver implements ResizeObserver {
  private readonly targets = new Set<Element>()
  private readonly onResize: () => void

  constructor(callback: ResizeObserverCallback) {
    this.onResize = () => callback([], this)
  }

  observe(target: Element): void {
    this.targets.add(target)
    target.addEventListener('resize', this.onResize)
  }

  unobserve(target: Element): void {
    target.removeEventListener('resize', this.onResize)
    this.targets.delete(target)
  }

  disconnect(): void {
    for (const target of this.targets) {
      this.unobserve(target)
    }
  }
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps the mounted BotGroup window constant as the composer inset grows', () => {
  // PR #68004: the extended scrollbar must not mount extra rows behind the composer.
  vi.useFakeTimers()
  vi.stubGlobal('ResizeObserver', TestResizeObserver)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return this.hasAttribute('data-index') ? 120 : 0
  })

  const viewport = document.createElement('div')
  viewport.setAttribute('data-native-chat-viewport', '')
  const scroller = document.createElement('div')
  viewport.append(scroller)
  Object.defineProperty(viewport, 'clientHeight', { value: 600 })
  Object.defineProperty(scroller, 'clientWidth', { value: 800 })
  let bottomInset = 0
  Object.defineProperty(scroller, 'clientHeight', { get: () => 600 + bottomInset })

  const messages = Array.from({ length: 1000 }, (_, sequence) => ({
    id: String(sequence),
    groupId: 'group',
    sequence,
    author: { kind: 'owner' as const },
    text: '',
    createdAt: 0,
    detached: true as const,
    turns: []
  }))
  const noop = () => {}
  render(
    <BotGroupMessageList
      messages={messages}
      hostId="local"
      groupId="group"
      threadId={undefined}
      tabId="tab"
      isVisible
      findActive={false}
      scrollRef={{ current: scroller }}
      programmaticScrollMarks={createProgrammaticScrollMarks()}
      readerAtEnd={() => false}
      leaveEnd={noop}
      ownerRows={new Map()}
      roomContext={null}
      fileContexts={new Map()}
      roomLinks={{ onLinkClick: undefined, request: noop, rootRef: { current: null } }}
      roomRows={new BotGroupTranscriptRows()}
      sessions={new Map()}
      onStop={noop}
      onReply={noop}
      scrollMessageToTop={noop}
    />,
    { container: scroller }
  )
  expect(scroller.querySelectorAll('[data-index]')).toHaveLength(11)

  act(() => {
    bottomInset = 300
    scroller.dispatchEvent(new Event('resize'))
  })
  expect(scroller.querySelectorAll('[data-index]')).toHaveLength(11)
})
