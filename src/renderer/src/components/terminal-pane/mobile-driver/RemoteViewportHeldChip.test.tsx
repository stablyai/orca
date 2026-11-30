// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HeldPaneRemoteViewportChip } from './RemoteViewportHeldChip'

type Grid = { cols: number; rows: number }

let resizeCallbacks: (() => void)[] = []

beforeEach(() => {
  resizeCallbacks = []
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resizeCallbacks.push(callback)
      }
      observe(): void {}
      disconnect(): void {}
    }
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderHeldPane(ownerGrid: Grid, paneGrid: Grid) {
  const container = document.createElement('div')
  const proposed = { ...paneGrid }
  const pane = { container, fitAddon: { proposeDimensions: () => ({ ...proposed }) } }
  const onFitHere = vi.fn()
  render(
    <HeldPaneRemoteViewportChip
      pane={pane}
      ownerGrid={ownerGrid}
      onFitHere={onFitHere}
      renderHeader={(chip) => (
        <div data-testid="title-row" className="pane-title-bar">
          <div className="flex min-w-0 flex-1">{chip}</div>
          <div className="pane-title-actions flex shrink-0">
            <button type="button">Split Terminal Right</button>
            <button type="button">Close</button>
          </div>
        </div>
      )}
    />
  )
  const resize = (next: Grid): void => {
    Object.assign(proposed, next)
    act(() => resizeCallbacks.forEach((callback) => callback()))
  }
  return { container, onFitHere, resize }
}

describe('HeldPaneRemoteViewportChip', () => {
  it('renders the pill in the title row ahead of the pane controls and reserves that row', () => {
    const { container, onFitHere } = renderHeldPane({ cols: 80, rows: 24 }, { cols: 120, rows: 40 })

    const pill = screen.getByRole('group', { name: 'Sized for another window' })
    const row = screen.getByTestId('title-row')
    expect(row.contains(pill)).toBe(true)
    expect(pill.className).not.toMatch(/\babsolute\b/)
    expect(pill.className).toContain('min-w-0')
    expect(
      pill.compareDocumentPosition(screen.getByText('Split Terminal Right')) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(container.hasAttribute('data-has-held-viewport')).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Fit here' }))
    expect(onFitHere).toHaveBeenCalledWith({ cols: 120, rows: 40 })
  })

  it('keeps the pill when only its own reserved row makes the pane match the owner', () => {
    const { container, resize } = renderHeldPane({ cols: 120, rows: 39 }, { cols: 120, rows: 40 })
    expect(container.hasAttribute('data-has-held-viewport')).toBe(true)

    // The reserved row costs a terminal row; dropping the pill would give it back and flicker forever.
    resize({ cols: 120, rows: 39 })
    expect(screen.queryByRole('group')).not.toBeNull()

    container.setAttribute('data-has-title', '')
    resize({ cols: 120, rows: 39 })
    expect(screen.queryByRole('group')).toBeNull()
    expect(container.hasAttribute('data-has-held-viewport')).toBe(false)
  })
})
