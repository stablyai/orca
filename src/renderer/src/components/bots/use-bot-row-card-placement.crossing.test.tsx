// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, fireEvent, render as mount, screen } from '@testing-library/react'
import { TooltipProvider } from '@/components/ui/tooltip'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WorkerActivityRow } from './WorkerActivityRow'

// A narrow right panel (its left edge 100 px from the window's) of 40 px worker rows from y = 100: a
// worker's 360 px card has no room beside it, so it opens 4 px below its row, over the next rows.
const ROW_TOP = 100
const ROW_HEIGHT = 40
let cardOverflows = true

function rowBox(index: number): DOMRect {
  const top = ROW_TOP + index * ROW_HEIGHT
  return DOMRect.fromRect({ x: 100, y: top, width: 300, height: ROW_HEIGHT })
}

const render = (ui: React.ReactElement) => mount(ui, { wrapper: TooltipProvider })

beforeEach(() => {
  vi.useFakeTimers()
  cardOverflows = true
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.matches('[data-right-sidebar-panel]')) {
      return DOMRect.fromRect({ x: 100, y: 0, width: 300, height: 800 })
    }
    if (this.matches('[data-slot="hover-card-content"]')) {
      const open = document.querySelector('[data-slot="hover-card-trigger"][data-state="open"]')
      const below = open ? open.getBoundingClientRect().bottom + 4 : 0
      return DOMRect.fromRect({ x: 100, y: below, width: 300, height: 200 })
    }
    const row = this.closest<HTMLElement>('[data-row]')
    return row
      ? rowBox(Number(row.dataset.row))
      : DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 })
  })
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return this.matches('[data-slot="hover-card-content"]') && cardOverflows ? 600 : 200
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200)
})

afterEach(() => {
  act(() => {
    vi.runOnlyPendingTimers()
  })
  vi.useRealTimers()
  vi.restoreAllMocks()
  cleanup()
})

const wait = (ms: number): void =>
  act(() => {
    vi.advanceTimersByTime(ms)
  })

const NAMES = ['Fix login', 'Write docs', 'Ship it']

function Rows(): React.JSX.Element {
  return (
    <div data-right-sidebar-panel="">
      {NAMES.map((name, index) => (
        <div key={name} data-row={index}>
          <WorkerActivityRow
            dispatchId={`w${index}`}
            title={name}
            dot={null}
            running
            coordinator="Planning"
            workspaceId={null}
            worker={null}
            summary={`${name} result`}
            canStop={false}
            target={{ kind: 'local' }}
            onOpen={vi.fn()}
          />
        </div>
      ))}
    </div>
  )
}

const trigger = (index: number): HTMLElement =>
  screen.getByRole('button', { name: `${NAMES[index]}, running` })
const openCard = (): Element | null =>
  document.querySelector('[data-slot="hover-card-content"][data-state="open"]')
const mouse = (x: number, y: number, relatedTarget?: EventTarget) => ({
  pointerType: 'mouse',
  clientX: x,
  clientY: y,
  relatedTarget
})

function hover(index: number): void {
  fireEvent.pointerEnter(trigger(index), mouse(200, rowBox(index).top + 20))
  wait(500)
}

it('keeps an overflowing card below its row while the pointer crosses the next row to it', () => {
  render(<Rows />)
  hover(0)
  expect(openCard()?.textContent).toContain('Fix login result')
  // Down out of the row, over the next row's top in the 4 px gap, then onto the card.
  fireEvent.pointerOut(trigger(0), mouse(200, 142, trigger(1)))
  fireEvent.pointerOver(trigger(1), mouse(200, 142, trigger(0)))
  fireEvent.pointerMove(document, mouse(200, 143))
  wait(150)
  expect(openCard()?.textContent).toContain('Fix login result')
  const card = openCard()!
  fireEvent.pointerOut(trigger(1), mouse(200, 145, card))
  fireEvent.pointerEnter(card, mouse(200, 145))
  wait(600)
  expect(openCard()?.textContent).toContain('Fix login result')
  // Scrolling the card keeps it.
  fireEvent.wheel(card, { deltaY: 120 })
  fireEvent.scroll(card)
  wait(200)
  expect(openCard()?.textContent).toContain('Fix login result')
})

it('closes the card at once when the pointer goes to a row away from it (control)', () => {
  render(<Rows />)
  hover(1)
  expect(openCard()?.textContent).toContain('Write docs result')
  // Up, to the row above: the card is below.
  fireEvent.pointerOut(trigger(1), mouse(200, 138, trigger(0)))
  fireEvent.pointerOver(trigger(0), mouse(200, 138, trigger(1)))
  wait(50)
  expect(openCard()).toBeNull()
})

it('closes a card that fits as the pointer leaves its row, so the next row takes it (control)', () => {
  cardOverflows = false
  render(<Rows />)
  hover(0)
  expect(openCard()?.textContent).toContain('Fix login result')
  fireEvent.pointerOut(trigger(0), mouse(200, 142, trigger(1)))
  fireEvent.pointerOver(trigger(1), mouse(200, 142, trigger(0)))
  wait(50)
  expect(openCard()).toBeNull()
})
