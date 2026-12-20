// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { useEffect, useLayoutEffect, useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useBotTranscriptFollow } from '../use-bot-transcript-follow'
import {
  BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE,
  useBotItemActivityWindow,
  type BotItemActivityWindowRow
} from './use-bot-item-activity-window'

const CLIENT_HEIGHT = 800
const CLAMPED_ROW_HEIGHT = 145
const UNCLAMPED_INITIAL_HEIGHT = 121
const FOLD_SHRINK_DELTA = 230

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('stays pinned to bottom when a remounted clamped slot transiently shrinks after an answer fold, and holds position when scrolled up', () => {
  let notifyIntersect: ((entry: IntersectionObserverEntry) => void) | null = null
  const observedSlots = new Map<string, HTMLElement>()
  class StubIntersectionObserver implements IntersectionObserver {
    readonly root = null
    readonly rootMargin = '0px'
    readonly scrollMargin = '0px'
    readonly thresholds = [0]
    constructor(callback: IntersectionObserverCallback) {
      notifyIntersect = (entry) => callback([entry], this)
    }
    observe(target: Element): void {
      if (target instanceof HTMLElement) {
        const key = target.getAttribute(BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE)
        if (key) {
          observedSlots.set(key, target)
        }
      }
    }
    unobserve(): void {}
    disconnect(): void {}
    takeRecords(): IntersectionObserverEntry[] {
      return []
    }
  }

  const resizeCallbacks: (() => void)[] = []
  class StubResizeObserver {
    private readonly callback: () => void
    constructor(callback: ResizeObserverCallback) {
      this.callback = () => callback([], this)
      resizeCallbacks.push(this.callback)
    }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }

  vi.stubGlobal('IntersectionObserver', StubIntersectionObserver)
  vi.stubGlobal('ResizeObserver', StubResizeObserver)

  // Track synthetic scroll container geometry with Chromium-like scrollTop clamping.
  const rowHeights = new Map<string, number>()
  let tailExtraHeight = 200
  let clientHeight = CLIENT_HEIGHT
  let scrollTopValue = 0
  let scrollerNode: HTMLDivElement | null = null
  let scrollEventQueued = false

  const totalScrollHeight = (): number => {
    let sum = tailExtraHeight
    for (const h of rowHeights.values()) {
      sum += h
    }
    return sum
  }

  const clampScrollTop = (): void => {
    const max = Math.max(0, totalScrollHeight() - clientHeight)
    if (scrollTopValue > max) {
      scrollTopValue = max
      scrollEventQueued = true
    }
  }

  const rows: BotItemActivityWindowRow[] = Array.from({ length: 12 }, (_, i) => ({
    key: `row-${i}`,
    estimate: 150,
    keep: false
  }))
  for (const row of rows) {
    rowHeights.set(row.key, CLAMPED_ROW_HEIGHT)
  }

  // Mirrors BotItemClampedText: mounts 24px shorter (clamped=false), forces synchronous layout
  // in useLayoutEffect (causing Chromium to clamp scrollTop upward), then synchronously restores
  // full height (clamped=true) before paint so scrollHeight returns to the exact pre-clamp value.
  function ClampedRow({ rowKey }: { rowKey: string }) {
    const [clamped, setClamped] = useState(false)
    rowHeights.set(rowKey, clamped ? CLAMPED_ROW_HEIGHT : UNCLAMPED_INITIAL_HEIGHT)
    useLayoutEffect(() => {
      if (!clamped) {
        clampScrollTop()
        setClamped(true)
      }
    }, [clamped])
    return <div data-clamped={String(clamped)}>{rowKey}</div>
  }

  const stateRef: {
    current: { showJump: boolean; readerAtEnd: () => boolean; jumpToLatest: () => void } | null
  } = { current: null }

  function Harness({ itemCount }: { itemCount: number }) {
    const follow = useBotTranscriptFollow({
      itemCount,
      isWorking: false,
      isVisible: true,
      preserveReaderOnViewportResize: true
    })
    const win = useBotItemActivityWindow(rows, follow.repinIfFollowing)
    useEffect(() => {
      stateRef.current = {
        showJump: follow.showJump,
        readerAtEnd: follow.readerAtEnd,
        jumpToLatest: follow.jumpToLatest
      }
    })
    return (
      <div
        ref={(node) => {
          follow.scrollRef.current = node
          if (node && scrollerNode !== node) {
            scrollerNode = node
            Object.defineProperties(node, {
              scrollTop: {
                configurable: true,
                get: () => scrollTopValue,
                set: (next: number) => {
                  const max = Math.max(0, totalScrollHeight() - clientHeight)
                  scrollTopValue = Math.max(0, Math.min(next, max))
                }
              },
              scrollHeight: {
                configurable: true,
                get: () => totalScrollHeight()
              },
              clientHeight: {
                configurable: true,
                get: () => clientHeight
              }
            })
          }
        }}
        style={{ overflowY: 'auto' }}
        {...follow.scrollerProps}
      >
        <div ref={follow.contentRef}>
          <div ref={win.listRef}>
            {rows.map((row, index) => {
              const drawn = win.isDrawn(row, index)
              return (
                <div
                  key={row.key}
                  {...{ [BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE]: row.key }}
                  style={drawn ? undefined : { height: win.gapHeight(row) }}
                >
                  {drawn ? <ClampedRow rowKey={row.key} /> : null}
                </div>
              )
            })}
          </div>
        </div>
      </div>
    )
  }

  const { rerender } = render(<Harness itemCount={rows.length} />)
  const scroller = scrollerNode!
  expect(scroller).toBeTruthy()
  expect(notifyIntersect).not.toBeNull()

  const targetSlot = observedSlots.get('row-0')!
  expect(targetSlot).toBeTruthy()
  Object.defineProperty(targetSlot, 'offsetHeight', {
    configurable: true,
    get: () => rowHeights.get('row-0') ?? CLAMPED_ROW_HEIGHT
  })

  // Measure row-0 once as drawn (145px), then undraw it so its exact height (145px) is cached.
  const triggerIntersect = (isIntersecting: boolean): void => {
    const emptyRect = new DOMRect()
    const entry: IntersectionObserverEntry = {
      target: targetSlot,
      isIntersecting,
      boundingClientRect: emptyRect,
      intersectionRatio: isIntersecting ? 1 : 0,
      intersectionRect: emptyRect,
      rootBounds: null,
      time: 0
    }
    act(() => {
      notifyIntersect!(entry)
    })
  }
  triggerIntersect(true)
  triggerIntersect(false)
  act(() => {
    stateRef.current?.jumpToLatest()
  })
  scrollEventQueued = false

  // Ensure scroller is pinned at bottom (dist = 0).
  expect(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop).toBe(0)

  // Answer fold: question collapses + composer shrinks -> scrollTop clamps upward.
  tailExtraHeight -= FOLD_SHRINK_DELTA
  clientHeight += 30
  clampScrollTop()
  act(() => {
    rerender(<Harness itemCount={rows.length + 1} />)
  })
  if (scrollEventQueued) {
    scrollEventQueued = false
    act(() => {
      fireEvent.scroll(scroller)
    })
  }
  const postFoldMax = scroller.scrollHeight - scroller.clientHeight
  expect(scroller.scrollTop).toBe(postFoldMax)

  // IntersectionObserver pulls row-0 back into the drawn window (transient 145 -> 121 -> 145px).
  scrollEventQueued = false
  triggerIntersect(true)
  // Deliver the browser scroll event queued by Chromium's transient shrink-clamp.
  expect(scrollEventQueued).toBe(true)
  scrollEventQueued = false
  act(() => {
    fireEvent.scroll(scroller)
  })

  // Must remain pinned at bottom with no jump button.
  expect(scroller.scrollTop).toBe(postFoldMax)
  expect(stateRef.current?.showJump).toBe(false)

  // A follow-up comment arrives below: must auto-follow to the new bottom.
  tailExtraHeight += 180
  act(() => {
    rerender(<Harness itemCount={rows.length + 2} />)
    for (const cb of resizeCallbacks) {
      cb()
    }
  })
  expect(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop).toBe(0)
  expect(stateRef.current?.showJump).toBe(false)

  // Now scroll UP (detached reader) and trigger another remounted clamped slot: must NOT move to bottom.
  triggerIntersect(false)
  act(() => {
    fireEvent.wheel(scroller, { deltaY: -200 })
    scrollTopValue = Math.max(0, scrollTopValue - 300)
    fireEvent.scroll(scroller)
  })
  const scrolledUpTop = scrollTopValue
  expect(stateRef.current?.showJump).toBe(true)

  triggerIntersect(true)
  expect(scrollTopValue).toBe(scrolledUpTop)
  expect(stateRef.current?.showJump).toBe(true)

  // New comment below while scrolled up must hold reading position.
  tailExtraHeight += 150
  act(() => {
    rerender(<Harness itemCount={rows.length + 3} />)
    for (const cb of resizeCallbacks) {
      cb()
    }
  })
  expect(scrollTopValue).toBe(scrolledUpTop)
  expect(stateRef.current?.showJump).toBe(true)
})
