// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BotRowHoverCard } from './BotPanelRow'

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
