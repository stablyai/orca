// @vitest-environment happy-dom
import { useLayoutEffect, useRef } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeTestBotItem } from '../../../../shared/bots/bot-item.test-fixture'
import { BotRowHoverCard } from './BotPanelRow'
import { BotItemRowsWindow } from './items/BotItemRowsWindow'
import { useBotItemsViewport } from './items/bot-items-viewport'

const rect = (left: number, top: number, width: number, height: number): DOMRect =>
  DOMRect.fromRect({ x: left, y: top, width, height })

/** A panel whose left edge sits `panelLeft` px from the window's, holding one row: its title and ⋯. */
function renderRow(panelLeft: number) {
  const boxOf = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    if (this.hasAttribute('data-right-sidebar-panel')) {
      return rect(panelLeft, 0, 280, 600)
    }
    if (this.hasAttribute('data-row')) {
      return rect(panelLeft + 8, 100, 264, 28)
    }
    if (this.dataset.slot === 'hover-card-trigger') {
      return rect(panelLeft + 32, 104, 200, 20)
    }
    return boxOf.call(this)
  })
  render(
    <div data-right-sidebar-panel="">
      <div data-row="">
        <BotRowHoverCard card={<p>Last run failed</p>}>
          <button type="button">Reshare X post</button>
        </BotRowHoverCard>
        <button type="button">More</button>
      </div>
    </div>
  )
  return screen.getByRole('button', { name: 'Reshare X post' })
}

const card = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[data-slot="hover-card-content"]')

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1200)
  vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(800)
  // Chromium matches `:focus-visible` for focus set by code after any keyboard use.
  const matches = Element.prototype.matches
  vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
    this: Element,
    selector: string
  ) {
    return selector === ':focus-visible' || matches.call(this, selector)
  })
})

afterEach(() => {
  cleanup()
  vi.runOnlyPendingTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function tabTo(title: HTMLElement): Promise<void> {
  fireEvent.keyDown(document.body, { key: 'Tab' })
  act(() => title.focus())
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500)
  })
}

it('opens the card below its row when the room beside the panel is narrower than the card', async () => {
  await tabTo(renderRow(200))
  expect(card()?.dataset.side).toBe('bottom')
})

it('opens the card beside the panel while there is room for it', async () => {
  await tabTo(renderRow(600))
  expect(card()?.dataset.side).toBe('left')
})

it('closes the card when the row is pressed', async () => {
  await tabTo(renderRow(200))
  fireEvent.pointerDown(screen.getByRole('button', { name: 'More' }))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500)
  })
  expect(card()).toBeNull()
})

it('does not open the card when code moves focus to the row', async () => {
  const title = renderRow(600)
  act(() => title.focus())
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500)
  })
  expect(card()).toBeNull()
})

it('lets the pointer reach a card below its row when the card scrolls', async () => {
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return this.dataset.slot === 'hover-card-content' ? 400 : 0
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return this.dataset.slot === 'hover-card-content' ? 200 : 0
  })
  const title = renderRow(200)
  const mouse = { pointerType: 'mouse' }
  fireEvent.pointerEnter(title, mouse)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500)
  })
  expect(card()?.dataset.side).toBe('bottom')
  expect(card()?.hasAttribute('data-bot-row-card-pass-through')).toBe(false)
  fireEvent.pointerLeave(title, mouse)
  fireEvent.pointerEnter(card()!, mouse)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500)
  })
  expect(card()?.dataset.state).toBe('open')
})

const LONG_GROUP_ITEMS = Array.from({ length: 55 }, (_, index) =>
  makeTestBotItem(index + 1, { title: `Item ${index + 1}` })
)

function LongGroupPanel() {
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const viewport = useBotItemsViewport()
  useLayoutEffect(() => {
    viewport.attach(scrollerRef.current, listRef.current)
    viewport.flush()
    return () => viewport.attach(null, null)
  }, [viewport])
  return (
    <div data-right-sidebar-panel="">
      <div ref={scrollerRef} data-testid="scroller" style={{ height: 200, overflowY: 'auto' }}>
        <div ref={listRef}>
          <BotItemRowsWindow
            items={LONG_GROUP_ITEMS}
            placed={null}
            viewport={viewport}
            label="Waiting"
            renderRow={(item, tabbable) => (
              <BotRowHoverCard card={<p>{`Details for ${item.title}`}</p>}>
                <button type="button" data-bot-item-open="" tabIndex={tabbable ? undefined : -1}>
                  {item.title}
                </button>
              </BotRowHoverCard>
            )}
            backUid={null}
            onBackFocused={() => {}}
          />
        </div>
      </div>
    </div>
  )
}

it('previews rows navigated with ArrowDown, End, ArrowUp, and Home in a long virtualized group', async () => {
  const boxOf = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    if (this.hasAttribute('data-right-sidebar-panel')) {
      return rect(600, 0, 280, 600)
    }
    if (this.dataset.testid === 'scroller') {
      return rect(600, 0, 280, 200)
    }
    if (this.getAttribute('role') === 'grid') {
      return rect(600, 0, 280, 1650)
    }
    if (this.dataset.botItemIndex !== undefined) {
      return rect(600, 0, 280, 30)
    }
    if (this.dataset.slot === 'hover-card-trigger') {
      return rect(632, 104, 200, 20)
    }
    return boxOf.call(this)
  })
  render(<LongGroupPanel />)
  expect(screen.queryByRole('button', { name: 'Item 55' })).toBeNull()

  const press = async (
    from: HTMLElement,
    key: string,
    expectedName: string
  ): Promise<HTMLElement> => {
    fireEvent.keyDown(from, { key })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    const next = screen.getByRole('button', { name: expectedName })
    expect(document.activeElement).toBe(next)
    expect(card()?.textContent).toBe(`Details for ${expectedName}`)
    return next
  }

  const item1 = screen.getByRole('button', { name: 'Item 1' })
  act(() => item1.focus())
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500)
  })
  expect(card()).toBeNull()

  const item2 = await press(item1, 'ArrowDown', 'Item 2')
  const item55 = await press(item2, 'End', 'Item 55')
  const item54 = await press(item55, 'ArrowUp', 'Item 54')
  await press(item54, 'Home', 'Item 1')
})

it('does not open the card on modified row keys or non-navigation keys', async () => {
  const title = renderRow(600)
  for (const init of [
    { key: 'ArrowDown', shiftKey: true },
    { key: 'ArrowUp', altKey: true },
    { key: 'Home', ctrlKey: true },
    { key: 'End', metaKey: true },
    { key: 'Escape' }
  ]) {
    fireEvent.keyDown(document.body, init)
    act(() => title.focus())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(card()).toBeNull()
    act(() => title.blur())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
  }
})
