// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from './dropdown-menu'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './tooltip'
import { OverlayAllowedContext } from '@/lib/overlay-allowed-context'

afterEach(() => {
  fireEvent(window, new PointerEvent('pointerdown', { pointerType: 'mouse' }))
  cleanup()
  vi.useRealTimers()
})

describe('TooltipTrigger aria-disabled click behavior', () => {
  it('keeps the tooltip pending and open across clicks on an aria-disabled trigger via asChild', () => {
    vi.useFakeTimers()

    render(
      <TooltipProvider delayDuration={600}>
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button" aria-disabled="true">
              Disabled action
            </button>
          </TooltipTrigger>
          <TooltipContent>Disabled reason</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button" aria-disabled="true">
              Other disabled action
            </button>
          </TooltipTrigger>
          <TooltipContent>Other disabled reason</TooltipContent>
        </Tooltip>
        <button type="button">Outside</button>
      </TooltipProvider>
    )

    const trigger = screen.getByRole('button', { name: 'Disabled action' })
    const otherDisabled = screen.getByRole('button', { name: 'Other disabled action' })
    const outside = screen.getByRole('button', { name: 'Outside' })

    fireEvent.pointerMove(trigger, { pointerType: 'mouse' })
    act(() => {
      vi.advanceTimersByTime(200)
    })
    expect(trigger.dataset.state).toBe('closed')

    const closedPointerDown = new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      pointerType: 'mouse'
    })
    fireEvent(trigger, closedPointerDown)
    expect(closedPointerDown.defaultPrevented).toBe(false)

    const firstClick = new MouseEvent('click', { bubbles: true, cancelable: true })
    fireEvent(trigger, firstClick)
    expect(firstClick.defaultPrevented).toBe(true)

    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(trigger.dataset.state).not.toBe('closed')

    // Flush DismissableLayer's setTimeout(..., 0) that attaches its document pointerdown listener.
    act(() => {
      vi.advanceTimersByTime(0)
    })

    const openPointerDown = new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      pointerType: 'mouse'
    })
    fireEvent(trigger, openPointerDown)
    expect(openPointerDown.defaultPrevented).toBe(true)

    const secondClick = new MouseEvent('click', { bubbles: true, cancelable: true })
    fireEvent(trigger, secondClick)
    expect(secondClick.defaultPrevented).toBe(true)
    expect(trigger.dataset.state).not.toBe('closed')

    // Pressing a different closed aria-disabled trigger outside still dismisses the open tooltip.
    fireEvent(
      otherDisabled,
      new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse' })
    )
    expect(trigger.dataset.state).toBe('closed')

    // Reopen and verify pressing an unrelated outside element still closes it.
    fireEvent.pointerLeave(trigger, { pointerType: 'mouse' })
    fireEvent.pointerMove(trigger, { pointerType: 'mouse' })
    act(() => {
      vi.advanceTimersByTime(600)
    })
    expect(trigger.dataset.state).not.toBe('closed')
    act(() => {
      vi.advanceTimersByTime(0)
    })
    fireEvent(
      outside,
      new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse' })
    )
    expect(trigger.dataset.state).toBe('closed')
  })

  it('does not preventDefault on enabled triggers so Radix still cancels and dismisses on click', () => {
    vi.useFakeTimers()

    render(
      <TooltipProvider delayDuration={600}>
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button">Enabled action</button>
          </TooltipTrigger>
          <TooltipContent>Enabled hint</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    )

    const trigger = screen.getByRole('button', { name: 'Enabled action' })

    fireEvent.pointerMove(trigger, { pointerType: 'mouse' })
    act(() => {
      vi.advanceTimersByTime(200)
    })

    const earlyClick = new MouseEvent('click', { bubbles: true, cancelable: true })
    fireEvent(trigger, earlyClick)
    expect(earlyClick.defaultPrevented).toBe(false)

    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(trigger.dataset.state).toBe('closed')

    fireEvent.pointerLeave(trigger, { pointerType: 'mouse' })
    fireEvent.pointerMove(trigger, { pointerType: 'mouse' })
    act(() => {
      vi.advanceTimersByTime(600)
    })
    expect(trigger.dataset.state).not.toBe('closed')

    act(() => {
      vi.advanceTimersByTime(0)
    })

    const openPointerDown = new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      pointerType: 'mouse'
    })
    fireEvent(trigger, openPointerDown)
    expect(openPointerDown.defaultPrevented).toBe(false)

    const openClick = new MouseEvent('click', { bubbles: true, cancelable: true })
    fireEvent(trigger, openClick)
    expect(openClick.defaultPrevented).toBe(false)
    expect(trigger.dataset.state).toBe('closed')
  })

  it('still cancels the tooltip when an enabled trigger synchronously sets aria-disabled in onClick', () => {
    vi.useFakeTimers()

    render(
      <TooltipProvider delayDuration={600}>
        <Tooltip>
          <TooltipTrigger
            type="button"
            onClick={(event) => {
              event.currentTarget.setAttribute('aria-disabled', 'true')
            }}
          >
            Submit action
          </TooltipTrigger>
          <TooltipContent>Submit hint</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    )

    const trigger = screen.getByRole('button', { name: 'Submit action' })

    fireEvent.pointerMove(trigger, { pointerType: 'mouse' })
    act(() => {
      vi.advanceTimersByTime(200)
    })

    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    fireEvent(trigger, click)
    expect(trigger.getAttribute('aria-disabled')).toBe('true')
    expect(click.defaultPrevented).toBe(false)

    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(trigger.dataset.state).toBe('closed')
  })

  it('still cancels the tooltip when an enabled asChild trigger synchronously sets aria-disabled in onClick', () => {
    vi.useFakeTimers()

    render(
      <TooltipProvider delayDuration={600}>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={(event) => {
                event.currentTarget.setAttribute('aria-disabled', 'true')
              }}
            >
              Submit asChild action
            </button>
          </TooltipTrigger>
          <TooltipContent>Submit asChild hint</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    )

    const trigger = screen.getByRole('button', { name: 'Submit asChild action' })

    fireEvent.pointerMove(trigger, { pointerType: 'mouse' })
    act(() => {
      vi.advanceTimersByTime(200)
    })

    const click = new MouseEvent('click', { bubbles: true, cancelable: true })
    fireEvent(trigger, click)
    expect(trigger.getAttribute('aria-disabled')).toBe('true')
    expect(click.defaultPrevented).toBe(false)

    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(trigger.dataset.state).toBe('closed')
  })

  it('tracks open state per tooltip instance even when a child overwrites data-state', () => {
    vi.useFakeTimers()

    render(
      <TooltipProvider delayDuration={600}>
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button" aria-disabled="true">
              Disabled trigger A
            </button>
          </TooltipTrigger>
          <TooltipContent>Reason A</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button" aria-disabled="true" data-state="unchecked">
              Disabled radio B
            </button>
          </TooltipTrigger>
          <TooltipContent>Reason B</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    )

    const triggerA = screen.getByRole('button', { name: 'Disabled trigger A' })
    const triggerB = screen.getByRole('button', { name: 'Disabled radio B' })

    // (b) Pressing closed trigger B with data-state="unchecked" must not preventDefault pointerdown.
    const closedBPointerDown = new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      pointerType: 'mouse'
    })
    fireEvent(triggerB, closedBPointerDown)
    expect(closedBPointerDown.defaultPrevented).toBe(false)

    // Open trigger A's tooltip and flush DismissableLayer's setTimeout(..., 0).
    fireEvent.pointerMove(triggerA, { pointerType: 'mouse' })
    act(() => {
      vi.advanceTimersByTime(600)
    })
    expect(triggerA.dataset.state).not.toBe('closed')
    act(() => {
      vi.advanceTimersByTime(0)
    })

    // (c) Pressing trigger A while open still keeps trigger A's tooltip open.
    const openAPointerDown = new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      pointerType: 'mouse'
    })
    fireEvent(triggerA, openAPointerDown)
    expect(openAPointerDown.defaultPrevented).toBe(true)
    expect(triggerA.dataset.state).not.toBe('closed')

    // (a) Pressing closed trigger B (with data-state="unchecked") must dismiss trigger A's tooltip.
    const outsideBPointerDown = new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      pointerType: 'mouse'
    })
    fireEvent(triggerB, outsideBPointerDown)
    expect(outsideBPointerDown.defaultPrevented).toBe(false)
    expect(triggerA.dataset.state).toBe('closed')
  })

  it('does not block DropdownMenuRadioItem onSelect when a disabled row is tapped by touch', async () => {
    const onSelect = vi.fn((event: Event) => {
      event.preventDefault()
    })

    render(
      <TooltipProvider delayDuration={600}>
        <DropdownMenu>
          <DropdownMenuTrigger>Open menu</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuRadioGroup value="">
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenuRadioItem value="disabled" aria-disabled="true" onSelect={onSelect}>
                    Disabled row
                  </DropdownMenuRadioItem>
                </TooltipTrigger>
                <TooltipContent>Disabled reason</TooltipContent>
              </Tooltip>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </TooltipProvider>
    )

    // Hybrid device: open menu with mouse, then tap the disabled row with touch.
    const menuTrigger = screen.getByRole('button', { name: 'Open menu' })
    fireEvent(
      menuTrigger,
      new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse' })
    )
    const item = await screen.findByRole('menuitemradio', { name: 'Disabled row' })

    const touchDown = new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      pointerType: 'touch'
    })
    fireEvent(item, touchDown)
    expect(touchDown.defaultPrevented).toBe(false)

    fireEvent(
      item,
      new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'touch' })
    )
    const tapClick = new MouseEvent('click', { bubbles: true, cancelable: true })
    fireEvent(item, tapClick)

    expect(tapClick.defaultPrevented).toBe(false)
    expect(onSelect).toHaveBeenCalledTimes(1)
  })
})

describe('Tooltip in a kept-mounted view that is hidden', () => {
  function KeptMountedTooltip({ visible }: { visible: boolean }): React.JSX.Element {
    return (
      <OverlayAllowedContext.Provider value={visible}>
        <TooltipProvider delayDuration={600}>
          <Tooltip>
            <TooltipTrigger>Refresh</TooltipTrigger>
            <TooltipContent>Refresh tasks</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </OverlayAllowedContext.Provider>
    )
  }

  const tooltipContent = (): Element | null =>
    document.body.querySelector('[data-slot="tooltip-content"]')

  it('closes an open tooltip on hide without a pointer leave, and stays closed on return', () => {
    vi.useFakeTimers()
    const view = render(<KeptMountedTooltip visible />)
    fireEvent.pointerMove(screen.getByRole('button', { name: 'Refresh' }), { pointerType: 'mouse' })
    act(() => {
      vi.advanceTimersByTime(600)
    })
    expect(tooltipContent()).not.toBeNull()

    view.rerender(<KeptMountedTooltip visible={false} />)
    expect(tooltipContent()).toBeNull()

    view.rerender(<KeptMountedTooltip visible />)
    expect(tooltipContent()).toBeNull()
  })
})
