// @vitest-environment happy-dom
import { useRef } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isInRightSidebarSeamBand, useRightSidebarSeamBand } from './right-sidebar-seam-band'

const SEAM = 100

function Harness({
  startResize,
  row
}: {
  startResize: (event: React.MouseEvent) => void
  row: { onPointerDown: () => void; onMouseDown: () => void }
}): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const handleRef = useRef<HTMLDivElement | null>(null)
  const band = useRightSidebarSeamBand({ containerRef, handleRef, startResize })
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
  render(<Harness startResize={startResize} row={row} />)
  return { startResize, row, rowEl: screen.getByTestId('row') }
}

function press(target: HTMLElement, clientX: number, pointerType = 'mouse'): void {
  fireEvent.pointerDown(target, { pointerType, button: 0, clientX })
  fireEvent.mouseDown(target, { button: 0, clientX })
}

afterEach(cleanup)

describe('isInRightSidebarSeamBand', () => {
  it('covers 4 px to just under 8 px past the seam, beside the 4 px handle', () => {
    expect(isInRightSidebarSeamBand(SEAM + 3.9, SEAM)).toBe(false)
    expect(isInRightSidebarSeamBand(SEAM + 4, SEAM)).toBe(true)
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

  it('leaves touch presses in the band to the row', () => {
    const { startResize, row, rowEl } = setup()
    press(rowEl, SEAM + 6, 'touch')
    expect(startResize).not.toHaveBeenCalled()
    expect(row.onPointerDown).toHaveBeenCalledTimes(1)
  })

  it('ignores secondary-button presses', () => {
    const { startResize, rowEl } = setup()
    fireEvent.pointerDown(rowEl, { pointerType: 'mouse', button: 2, clientX: SEAM + 6 })
    fireEvent.mouseDown(rowEl, { button: 2, clientX: SEAM + 6 })
    expect(startResize).not.toHaveBeenCalled()
  })

  it('tints the handle and sets the resize cursor only while the pointer is in the band', () => {
    const { rowEl } = setup()
    const column = screen.getByTestId('column')
    const handle = screen.getByTestId('handle')
    fireEvent.mouseMove(rowEl, { clientX: SEAM + 5, buttons: 0 })
    expect(column.hasAttribute('data-right-sidebar-seam-hover')).toBe(true)
    expect(handle.hasAttribute('data-seam-hover')).toBe(true)
    fireEvent.mouseMove(rowEl, { clientX: SEAM + 20, buttons: 0 })
    expect(column.hasAttribute('data-right-sidebar-seam-hover')).toBe(false)
    expect(handle.hasAttribute('data-seam-hover')).toBe(false)
    fireEvent.mouseMove(rowEl, { clientX: SEAM + 5, buttons: 0 })
    fireEvent.mouseLeave(column)
    expect(handle.hasAttribute('data-seam-hover')).toBe(false)
  })
})
