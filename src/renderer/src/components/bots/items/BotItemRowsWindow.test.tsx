// @vitest-environment happy-dom
import { Profiler, useLayoutEffect, useRef } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import { BotItemRowsWindow } from './BotItemRowsWindow'
import { useBotItemsViewport, type BotItemsViewport } from './bot-items-viewport'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function makeItems(count: number): BotItem[] {
  return Array.from({ length: count }, (_, index) =>
    makeTestBotItem(index + 1, {
      status: 'planned',
      owner: { botId: 'bot-a', name: 'Bot A' },
      chat: { kind: 'chat', id: 'chat-a', title: 'Chat A' }
    })
  )
}

function WindowHarness({
  items,
  placed = null,
  scrollTop = 0,
  viewportRef,
  onCommit
}: {
  items: readonly BotItem[]
  placed?: ((item: BotItem) => boolean) | null
  scrollTop?: number
  viewportRef?: React.RefObject<BotItemsViewport | null>
  onCommit?: () => void
}): React.JSX.Element {
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const viewport = useBotItemsViewport()
  if (viewportRef) {
    viewportRef.current = viewport
  }
  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    if (scroller) {
      scroller.scrollTop = scrollTop
    }
    viewport.attach(scroller, listRef.current)
    viewport.flush()
    return () => viewport.attach(null, null)
  }, [viewport, scrollTop])
  return (
    <div ref={scrollerRef} data-testid="scroller" style={{ height: 200, overflowY: 'auto' }}>
      <div ref={listRef}>
        <Profiler
          id="bot-item-rows-window"
          onRender={() => {
            onCommit?.()
          }}
        >
          <BotItemRowsWindow
            items={items}
            placed={placed}
            viewport={viewport}
            label="Planned"
            renderRow={(item) => <div data-item={item.uid}>{item.title}</div>}
            backUid={null}
            onBackFocused={() => {}}
          />
        </Profiler>
      </div>
    </div>
  )
}

it('settles without React #185 under subpixel DPI height snapping and still re-measures on font-size change', async () => {
  const items = makeItems(60)
  // Mark row 0 (the pinned tab stop) as tall so the first non-tall drawn row is windowRange.start.
  const placed = (item: BotItem): boolean => item.number === 1
  const viewportRef: { current: BotItemsViewport | null } = { current: null }
  let fontScaledHeight: number | null = null

  // Simulate Windows 125% DPI subpixel layout snapping: a row's reported client height shifts by
  // 1 physical pixel (0.8 CSS px) depending on the gap height above it. Without the fix, resetting
  // sizesKnown on |rect.height - geometry.total| > 1 bounces sizes between 29.6 and 30.4 inside
  // useLayoutEffect([geometry]) until React #185 throws.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    if (this.dataset.testid === 'scroller') {
      return new DOMRect(0, 0, 320, 200)
    }
    if (this.getAttribute('role') === 'grid') {
      return new DOMRect(0, -1200, 320, fontScaledHeight ? items.length * fontScaledHeight : 1810)
    }
    const rowIndex = this.dataset.botItemIndex
    if (rowIndex !== undefined) {
      if (fontScaledHeight !== null) {
        return new DOMRect(0, 0, 320, fontScaledHeight)
      }
      if (Number(rowIndex) === 0) {
        return new DOMRect(0, 0, 320, 46)
      }
      const prevGap = this.previousElementSibling as HTMLElement | null
      const gapTop = Math.round(Number.parseFloat(prevGap?.style.height || '0') || 0)
      const dpr = 1.25
      const snappedHeight = (Math.round((gapTop + 29.8) * dpr) - Math.round(gapTop * dpr)) / dpr
      return new DOMRect(0, 0, 320, snappedHeight)
    }
    return new DOMRect(0, 0, 320, 30)
  })

  render(<WindowHarness items={items} placed={placed} scrollTop={1200} viewportRef={viewportRef} />)

  await act(async () => {
    await Promise.resolve()
  })
  act(() => {
    viewportRef.current?.flush()
  })

  const grid = screen.getByRole('grid', { name: 'Planned' })
  const windowedIndexes = (): number[] =>
    Array.from(grid.querySelectorAll('[data-bot-item-index]'))
      .map((el) => Number(el.getAttribute('data-bot-item-index')))
      .filter((index) => index > 0)

  const initialFirstIndex = windowedIndexes()[0]!
  expect(initialFirstIndex).toBeGreaterThan(20)

  // Wait for the previous flush microtask guard to release before simulating a typography change.
  await act(async () => {
    await Promise.resolve()
  })

  // A genuine typography change must still invalidate and re-measure row height once.
  fontScaledHeight = 40
  grid.style.fontSize = '18px'
  act(() => {
    viewportRef.current?.flush()
  })

  const resizedFirstIndex = windowedIndexes()[0]!
  expect(resizedFirstIndex).toBeLessThan(initialFirstIndex)
})

it('skips redundant layout-effect range updates for a short group when item order is unchanged', () => {
  const first = makeItems(5)
  let commits = 0

  const view = render(
    <WindowHarness
      items={first}
      onCommit={() => {
        commits += 1
      }}
    />
  )
  expect(commits).toBe(1)

  // Fresh array with identical item UIDs should render once without a follow-up setRange commit.
  view.rerender(
    <WindowHarness
      items={[...first]}
      onCommit={() => {
        commits += 1
      }}
    />
  )
  expect(commits).toBe(2)
})
