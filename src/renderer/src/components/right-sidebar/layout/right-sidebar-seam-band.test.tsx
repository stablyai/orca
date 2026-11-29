// @vitest-environment happy-dom
import { useRef } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isInRightSidebarSeamBand, useRightSidebarSeamBand } from './right-sidebar-seam-band'

const SEAM = 100

function Harness({
  startResize,
  row,
  enabled = true
}: {
  startResize: (event: React.MouseEvent) => void
  row: { onPointerDown: () => void; onMouseDown: () => void }
  enabled?: boolean
}): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const handleRef = useRef<HTMLDivElement | null>(null)
  const band = useRightSidebarSeamBand({ enabled, containerRef, handleRef, startResize })
  return (
    <div
      ref={(element) => {
        containerRef.current = element
        if (element) {
          element.getBoundingClientRect = () => ({ left: SEAM }) as DOMRect
        }
      }}
    >
      <div data-testid="column" {...band}>
        <button type="button" data-testid="row" {...row}>
          row
        </button>
        <div data-testid="handle" ref={handleRef} />
      </div>
    </div>
  )
}

function setup() {
  const startResize = vi.fn()
  const row = { onPointerDown: vi.fn(), onMouseDown: vi.fn() }
  const view = render(<Harness startResize={startResize} row={row} />)
  const rerender = (enabled: boolean): void =>
    view.rerender(<Harness startResize={startResize} row={row} enabled={enabled} />)
  return { startResize, row, rowEl: screen.getByTestId('row'), rerender }
}

function press(
  target: HTMLElement,
  clientX: number,
  { pointerType = 'mouse', button = 0, ctrlKey = false } = {}
): void {
  fireEvent.pointerDown(target, { pointerType, button, ctrlKey, clientX })
  fireEvent.mouseDown(target, { button, ctrlKey, clientX })
}

function hover(target: HTMLElement, clientX: number, pointerType = 'mouse', buttons = 0): void {
  fireEvent.pointerMove(target, { pointerType, buttons, clientX })
}

afterEach(cleanup)

describe('isInRightSidebarSeamBand', () => {
  it('covers the seam to just under 8 px past it', () => {
    expect(isInRightSidebarSeamBand(SEAM, SEAM)).toBe(true)
    expect(isInRightSidebarSeamBand(SEAM + 2, SEAM)).toBe(true)
    expect(isInRightSidebarSeamBand(SEAM + 7.9, SEAM)).toBe(true)
    expect(isInRightSidebarSeamBand(SEAM + 8, SEAM)).toBe(false)
    expect(isInRightSidebarSeamBand(SEAM - 2, SEAM)).toBe(false)
  })
})

describe('useRightSidebarSeamBand', () => {
  it('starts the resize from a mouse press in the band and hides the press from the row', () => {
    const { startResize, row, rowEl } = setup()
    press(rowEl, SEAM + 6)
    expect(startResize).toHaveBeenCalledTimes(1)
    expect(row.onPointerDown).not.toHaveBeenCalled()
    expect(row.onMouseDown).not.toHaveBeenCalled()
  })

  it('leaves presses past the band to the row', () => {
    const { startResize, row, rowEl } = setup()
    press(rowEl, SEAM + 8)
    expect(startResize).not.toHaveBeenCalled()
    expect(row.onPointerDown).toHaveBeenCalledTimes(1)
    expect(row.onMouseDown).toHaveBeenCalledTimes(1)
  })

  it('catches presses on whatever covers the handle, such as a sticky header', () => {
    const { startResize, row, rowEl } = setup()
    press(rowEl, SEAM + 2)
    expect(startResize).toHaveBeenCalledTimes(1)
    expect(row.onPointerDown).not.toHaveBeenCalled()
  })

  it('leaves presses on the handle to the handle', () => {
    const { startResize } = setup()
    press(screen.getByTestId('handle'), SEAM + 2)
    expect(startResize).not.toHaveBeenCalled()
  })

  it('leaves touch presses in the band to the row', () => {
    const { startResize, row, rowEl } = setup()
    press(rowEl, SEAM + 6, { pointerType: 'touch' })
    expect(startResize).not.toHaveBeenCalled()
    expect(row.onPointerDown).toHaveBeenCalledTimes(1)
  })

  it('leaves secondary-button and Ctrl+click (macOS context menu) presses to the row', () => {
    const { startResize, row, rowEl } = setup()
    press(rowEl, SEAM + 6, { button: 2 })
    press(rowEl, SEAM + 6, { ctrlKey: true })
    expect(startResize).not.toHaveBeenCalled()
    expect(row.onPointerDown).toHaveBeenCalledTimes(2)
  })

  it('ignores presses while collapsed', () => {
    const { startResize, rowEl, rerender } = setup()
    rerender(false)
    press(rowEl, SEAM + 6)
    expect(startResize).not.toHaveBeenCalled()
  })

  it('tints the handle and sets the resize cursor only while the pointer is in the band', () => {
    const { rowEl } = setup()
    const column = screen.getByTestId('column')
    const handle = screen.getByTestId('handle')
    hover(rowEl, SEAM + 5)
    expect(column.hasAttribute('data-right-sidebar-seam-hover')).toBe(true)
    expect(handle.hasAttribute('data-seam-hover')).toBe(true)
    hover(rowEl, SEAM + 20)
    expect(column.hasAttribute('data-right-sidebar-seam-hover')).toBe(false)
    expect(handle.hasAttribute('data-seam-hover')).toBe(false)
    hover(rowEl, SEAM + 5)
    fireEvent.pointerLeave(column)
    expect(handle.hasAttribute('data-seam-hover')).toBe(false)
  })

  it('hovers for the mouse only and clears while a button is down', () => {
    const { rowEl } = setup()
    const handle = screen.getByTestId('handle')
    hover(rowEl, SEAM + 5, 'touch')
    expect(handle.hasAttribute('data-seam-hover')).toBe(false)
    hover(rowEl, SEAM + 5)
    hover(rowEl, SEAM + 5, 'mouse', 1)
    expect(handle.hasAttribute('data-seam-hover')).toBe(false)
  })

  it('clears the hover when the panel collapses under a still pointer', () => {
    const { rowEl, rerender } = setup()
    hover(rowEl, SEAM + 5)
    rerender(false)
    expect(screen.getByTestId('column').hasAttribute('data-right-sidebar-seam-hover')).toBe(false)
    expect(screen.getByTestId('handle').hasAttribute('data-seam-hover')).toBe(false)
  })
})
