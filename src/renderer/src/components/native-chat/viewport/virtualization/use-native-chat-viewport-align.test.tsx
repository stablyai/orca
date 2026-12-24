// @vitest-environment happy-dom

import { act, cleanup, render } from '@testing-library/react'
import { _resetIOSDetectionForTests } from '@tanstack/react-virtual'
import { useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { useNativeChatTranscriptWindow } from './use-native-chat-transcript-window'
import type { NativeChatTranscriptWindow } from './native-chat-transcript-window-types'

const VIEWPORT_PX = 400
const ROW_PX = 100

function rows(ids: readonly string[]): NativeChatTranscriptSlot[] {
  return ids.map((id) => ({
    kind: 'subagent',
    agentId: id,
    turnKey: undefined,
    entry: undefined,
    estimatedHeight: ROW_PX
  }))
}

function range(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => `${prefix}${index}`)
}

/** A scroller whose height is the rendered transcript's, with the browser's scrollTop clamping. */
function makeScroller(totalSize: () => number): HTMLDivElement {
  const scroller = document.createElement('div')
  let top = 0
  const max = (): number => Math.max(0, totalSize() - VIEWPORT_PX)
  Object.defineProperties(scroller, {
    clientHeight: { get: () => VIEWPORT_PX },
    offsetHeight: { get: () => VIEWPORT_PX },
    offsetWidth: { get: () => 800 },
    scrollHeight: { get: () => Math.max(totalSize(), VIEWPORT_PX) },
    scrollTop: {
      get: () => top,
      set: (value: number) => {
        top = Math.max(0, Math.min(value, max()))
      }
    },
    scrollTo: {
      value: (options: ScrollToOptions) => {
        const previous = top
        scroller.scrollTop = options.top ?? top
        if (top !== previous) {
          scroller.dispatchEvent(new Event('scroll'))
        }
      }
    }
  })
  return scroller
}

function mountTranscript(tail: readonly string[]) {
  const frames: FrameRequestCallback[] = []
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    frames.push(callback)
    return frames.length
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
  const runFrames = (): void => {
    for (let i = 0; i < 20 && frames.length > 0; i += 1) {
      act(() => {
        for (const frame of frames.splice(0)) {
          frame(0)
        }
      })
    }
  }

  const view: { current: NativeChatTranscriptWindow | null } = { current: null }
  const scroller = makeScroller(() => view.current?.totalSize ?? 0)
  function Harness({ slots }: { slots: readonly NativeChatTranscriptSlot[] }) {
    const scrollRef = useRef<HTMLDivElement | null>(scroller)
    view.current = useNativeChatTranscriptWindow({
      scrollRef,
      slots,
      isVisible: true,
      revealIndex: -1,
      transcriptKey: 'chat'
    })
    return null
  }

  const { rerender } = render(<Harness slots={rows(tail)} />)
  runFrames()
  const jumpTo = (index: number): void => {
    const row = document.createElement('div')
    row.dataset.index = String(index)
    act(() => view.current?.alignToViewportTop(row))
  }
  const show = (ids: readonly string[]): void => {
    rerender(<Harness slots={rows(ids)} />)
    runFrames()
  }
  const rowInView = (id: string): number | undefined => {
    const top = view.current?.virtualItems.find((item) => item.key === `subagent-head:${id}`)?.start
    return top === undefined ? undefined : top - scroller.scrollTop
  }
  return { scroller, view, runFrames, jumpTo, show, rowInView }
}

/** Lets a test report a measured row's size, as the browser's ResizeObserver would. */
function stubRowResizeObserver(): (width: number, height: number) => void {
  let observed: (width: number, height: number) => void = () => {}
  vi.stubGlobal(
    'ResizeObserver',
    class implements ResizeObserver {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element): void {
        if (target.hasAttribute('data-index')) {
          observed = (width, height) => {
            const box = [{ inlineSize: width, blockSize: height }]
            this.callback(
              [
                {
                  target,
                  borderBoxSize: box,
                  contentBoxSize: box,
                  devicePixelContentBoxSize: box,
                  contentRect: new DOMRect(0, 0, width, height)
                }
              ],
              this
            )
          }
        }
      }
      unobserve(): void {}
      disconnect(): void {}
    }
  )
  return (width, height) => observed(width, height)
}

describe('useNativeChatViewportAlign', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it.each([
    [750, 900, 140, 100],
    [900, 750, 100, 140],
    [288.015625, 288.03125, 44, 22]
  ])(
    'anchors a backward reader for every cached resize of a row above it (%s to %s px)',
    (from, to, oldSize, newSize) => {
      const measure = stubRowResizeObserver()
      const { scroller, view } = mountTranscript(range('row-', 80))
      const row = render(<div key="first" data-index="14" ref={view.current?.measureRow} />)
      act(() => measure(from, oldSize))
      const scrollBack = (): number => {
        act(() => scroller.scrollTo({ top: scroller.scrollTop - 10 }))
        return scroller.scrollTop
      }
      act(() => scroller.scrollTo({ top: 2000 }))

      let top = scrollBack()
      act(() => measure(from, oldSize + 5))
      expect(scroller.scrollTop).toBe(top + 5)
      top = scrollBack()
      row.rerender(<div key="remounted" data-index="14" ref={view.current?.measureRow} />)
      act(() => measure(to, newSize))
      expect(scroller.scrollTop).toBe(top + newSize - (oldSize + 5))
      top = scrollBack()
      act(() => measure(to, newSize + 5))
      expect(scroller.scrollTop).toBe(top + 5)
      // A width-only observation has no height delta, so nothing moves.
      act(() => measure(from, newSize + 5))
      expect(scroller.scrollTop).toBe(top + 5)
      act(() => measure(from, newSize + 10))
      expect(scroller.scrollTop).toBe(top + 10)
    }
  )

  // The virtualizer folds a held correction into its offset before the DOM sees it; that is no unseen write.
  describe('while an iOS touch holds scroll writes', () => {
    afterEach(() => {
      _resetIOSDetectionForTests()
      vi.useRealTimers()
    })

    function holdAboveReader() {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
        'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15'
      )
      _resetIOSDetectionForTests()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const measure = stubRowResizeObserver()
      const { scroller, view } = mountTranscript(range('row-', 80))
      render(<div data-index="14" ref={view.current?.measureRow} />)
      act(() => measure(800, ROW_PX))
      act(() => scroller.scrollTo({ top: 2000 }))
      act(() => scroller.scrollTo({ top: 1990 }))
      scroller.dispatchEvent(new Event('touchstart'))
      let size = ROW_PX
      const resize = (delta: number): void => {
        size += delta
        act(() => measure(800, size))
      }
      const release = (): void => {
        scroller.dispatchEvent(new Event('touchend'))
        act(() => vi.advanceTimersByTime(200))
      }
      return { scroller, resize, release }
    }

    it.each([
      [[20, -20], 0],
      [[32, -24], 8],
      [[32, 24], 56]
    ])('compensates every resize of %j above the reader', (deltas, net) => {
      const { scroller, resize, release } = holdAboveReader()
      deltas.forEach(resize)
      expect(scroller.scrollTop).toBe(1990)
      release()
      expect(scroller.scrollTop).toBe(1990 + net)
    })

    it('still rejects a resize after an unseen DOM scroll write', () => {
      const { scroller, resize, release } = holdAboveReader()
      resize(32)
      scroller.scrollTop -= 12
      resize(24)
      release()
      // Only the first, held correction lands on top of the unseen write.
      expect(scroller.scrollTop).toBe(1978 + 32)
    })
  })

  it('keeps a jump on its row when older history is prepended while the jump settles', () => {
    const tail = range('new-', 200)
    const transcript = mountTranscript(tail)

    // The reading position restored onto the second-to-last turn, which sits too low to reach the top.
    transcript.jumpTo(198)
    const landed = transcript.rowInView('new-198')
    expect(landed).toBe(184)

    // The rest of the initial history lands before the jump's reconcile settles.
    transcript.show([...range('old-', 30), ...tail])

    expect(transcript.rowInView('new-198')).toBe(landed)
  })

  it('leaves a reader who moved off a landed jump without a gesture where they are', () => {
    const tail = range('new-', 200)
    const transcript = mountTranscript(tail)
    transcript.jumpTo(150)
    transcript.runFrames()
    expect(transcript.rowInView('new-150')).toBe(0)

    // A selection drag autoscrolls the view up without wheel, keys or a scrollbar press.
    act(() => {
      transcript.scroller.scrollTop = 25 * ROW_PX
      transcript.scroller.dispatchEvent(new Event('scroll'))
    })
    transcript.runFrames()
    const readerAt = transcript.rowInView('new-21')
    expect(readerAt).toBeDefined()
    transcript.show([...range('old-', 30), ...tail])

    expect(transcript.rowInView('new-21')).toBe(readerAt)
  })

  it('releases a jump whose row is gone instead of settling onto its old index', () => {
    const tail = range('new-', 200)
    const transcript = mountTranscript(tail)
    transcript.jumpTo(150)
    const readerAt = transcript.rowInView('new-151')

    transcript.show([...range('old-', 30), ...tail.filter((id) => id !== 'new-150')])

    expect(transcript.rowInView('new-151')).toBe(readerAt)
  })

  it('restores an off-window Find anchor into its row after an inset jump', () => {
    const transcript = mountTranscript(range('new-', 200))
    // A reader returning mid-message leaves scroll padding below zero.
    const row = document.createElement('div')
    row.dataset.index = '20'
    act(() => transcript.view.current?.alignToViewportTop(row, 'start', 60))
    transcript.runFrames()
    expect(transcript.rowInView('new-20')).toBe(-60)

    // Find closes with its anchor on a row the window has not mounted.
    act(() => transcript.view.current?.restoreFindAnchor('subagent-head:new-150', 30))
    transcript.runFrames()

    expect(transcript.rowInView('new-150')).toBe(-30)
  })
})
