// @vitest-environment happy-dom
// Perf contract (Issue #61346): reading-position scroll capture must make 0 querySelectorAll
// calls on the transcript scroller and must not measure deep message descendants.

import { act, cleanup, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  NativeChatViewTabContext,
  readNativeChatViewMemory,
  releaseNativeChatViewTabs
} from '../../pane/ownership/native-chat-view-memory'
import { useNativeChatReadingPosition } from './use-native-chat-reading-position'

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({ unifiedTabsByWorktree: { wt: [{ id: 'tab-perf' }] } })
  }
}))

const TAB = { tabId: 'tab-perf', worktreeId: 'wt' }
const NOOP = (): void => {}
const RETURN_FALSE = (): boolean => false

function setRect(element: HTMLElement, top: number, height: number): void {
  element.getBoundingClientRect = () => new DOMRect(0, top, 600, height)
}

function buildDeepSubtree(
  parent: HTMLElement,
  count: number,
  onDescendantMeasure: () => void
): void {
  const body = document.createElement('div')
  body.getBoundingClientRect = () => parent.getBoundingClientRect()
  parent.append(body)
  for (let i = 0; i < count; i += 1) {
    const token = document.createElement('span')
    token.setAttribute('data-index', String(i))
    token.getBoundingClientRect = () => {
      onDescendantMeasure()
      return new DOMRect(0, 0, 10, 10)
    }
    body.append(token)
  }
}

describe('useNativeChatReadingPosition scroll perf contract', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    cleanup()
    releaseNativeChatViewTabs([TAB.tabId])
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('captures window and waiting rows with 0 querySelectorAll calls and 0 deep descendant measurements', () => {
    const scroller = document.createElement('div')
    setRect(scroller, 100, 400)

    const outer = document.createElement('div')
    const column = document.createElement('div')
    column.setAttribute('data-native-chat-transcript-column', '')
    const windowEl = document.createElement('div')
    windowEl.setAttribute('data-native-chat-window', '')

    let descendantMeasures = 0
    const countDescendantMeasure = (): void => {
      descendantMeasures += 1
    }

    const row0 = document.createElement('div')
    row0.dataset.index = '0'
    setRect(row0, 0, 80)
    buildDeepSubtree(row0, 200, countDescendantMeasure)

    const row1 = document.createElement('div')
    row1.dataset.index = '1'
    setRect(row1, 80, 120)
    buildDeepSubtree(row1, 200, countDescendantMeasure)

    const row2 = document.createElement('div')
    row2.dataset.index = '2'
    setRect(row2, 200, 120)
    buildDeepSubtree(row2, 200, countDescendantMeasure)

    windowEl.append(document.createElement('div'), row0, row1, row2, document.createElement('div'))

    const liveLine = document.createElement('div')
    const waiting0 = document.createElement('div')
    waiting0.dataset.nativeChatWaitingIndex = '0'
    setRect(waiting0, 320, 80)
    buildDeepSubtree(waiting0, 200, countDescendantMeasure)

    column.append(windowEl, liveLine, waiting0)
    outer.append(column)
    scroller.append(outer)
    document.body.append(scroller)

    const queryAllSpy = vi.spyOn(scroller, 'querySelectorAll')
    const row2RectSpy = vi.spyOn(row2, 'getBoundingClientRect')
    const waiting0RectSpy = vi.spyOn(waiting0, 'getBoundingClientRect')

    function Harness({ isVisible }: { isVisible: boolean }) {
      const scrollRef = useRef<HTMLDivElement | null>(scroller)
      useNativeChatReadingPosition({
        positionKey: 'perf-chat',
        isVisible,
        ready: true,
        scrollRef,
        readerAtEnd: RETURN_FALSE,
        messageIdAt: (index) => `msg-${index}`,
        waitingMessageIdAt: (index) => `wait-${index}`,
        jumpTo: NOOP,
        onGiveUp: NOOP
      })
      return null
    }

    const view = render(
      <NativeChatViewTabContext value={TAB}>
        <Harness isVisible />
      </NativeChatViewTabContext>
    )

    // Scroll frames where row1 spans viewport top (100): must stop at row1 without measuring row2, waiting0, or descendants.
    for (let i = 0; i < 10; i += 1) {
      act(() => {
        scroller.dispatchEvent(new Event('scroll'))
        vi.advanceTimersToNextFrame()
      })
    }

    expect(queryAllSpy).toHaveBeenCalledTimes(0)
    expect(descendantMeasures).toBe(0)
    expect(row2RectSpy).toHaveBeenCalledTimes(0)
    expect(waiting0RectSpy).toHaveBeenCalledTimes(0)

    view.rerender(
      <NativeChatViewTabContext value={TAB}>
        <Harness isVisible={false} />
      </NativeChatViewTabContext>
    )
    expect(readNativeChatViewMemory(TAB, 'reading-position:perf-chat')).toEqual({
      messageId: 'msg-1',
      offset: 20
    })

    // Re-show and scroll past all window rows so the waiting row becomes the anchor.
    view.rerender(
      <NativeChatViewTabContext value={TAB}>
        <Harness isVisible />
      </NativeChatViewTabContext>
    )
    setRect(row0, -300, 80)
    setRect(row1, -220, 120)
    setRect(row2, -100, 120)
    setRect(waiting0, 75, 80)

    act(() => {
      scroller.dispatchEvent(new Event('scroll'))
      vi.advanceTimersToNextFrame()
    })

    expect(queryAllSpy).toHaveBeenCalledTimes(0)
    expect(descendantMeasures).toBe(0)

    view.rerender(
      <NativeChatViewTabContext value={TAB}>
        <Harness isVisible={false} />
      </NativeChatViewTabContext>
    )
    expect(readNativeChatViewMemory(TAB, 'reading-position:perf-chat')).toEqual({
      messageId: 'wait-0',
      offset: 25
    })

    scroller.remove()
  })
})
