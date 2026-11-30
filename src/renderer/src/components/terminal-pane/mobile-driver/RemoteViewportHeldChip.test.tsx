// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StableCellFitAddon } from '@/lib/pane-manager/terminal-fit/terminal-stable-cell-fit-addon'
import { HeldPaneRemoteViewportChip } from './RemoteViewportHeldChip'

const CELL = { width: 8, height: 16 }
const PADDING_Y = 4
const HELD_ROW = 30
// What terminal.css takes from the terminal host for the usual inset and for the pill's row.
const USUAL_HOST_HEIGHT = (paneHeight: number, paddingY: number): number =>
  paneHeight - 2 * paddingY
const HELD_HOST_HEIGHT = (paneHeight: number, paddingY: number): number =>
  paneHeight - HELD_ROW - paddingY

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
  document.documentElement.style.setProperty('--orca-pane-title-height', '24px')
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

/** A pane whose host box follows terminal.css: the pill's row shrinks the host while the pane attribute is set. */
function mountPane(paneHeight: number, paneWidth: number, paddingY = PADDING_Y) {
  const container = document.createElement('div')
  container.style.setProperty('--pane-padding-y', `${paddingY}px`)
  const host = document.createElement('div')
  const element = document.createElement('div')
  host.append(element)
  container.append(host)
  document.body.append(container)
  const size = { height: paneHeight, width: paneWidth }
  const layout = (): void => {
    const held = container.hasAttribute('data-has-held-viewport')
    container.style.setProperty('--orca-pane-title-height', held ? `${HELD_ROW}px` : '24px')
    host.style.width = `${size.width}px`
    host.style.height = `${held ? HELD_HOST_HEIGHT(size.height, paddingY) : USUAL_HOST_HEIGHT(size.height, paddingY)}px`
  }
  layout()
  // Stand in for CSS: the host box follows the pane attribute synchronously.
  const setAttribute = container.setAttribute.bind(container)
  const removeAttribute = container.removeAttribute.bind(container)
  container.setAttribute = (name: string, value: string): void => {
    setAttribute(name, value)
    if (name === 'data-has-held-viewport') {
      layout()
    }
  }
  container.removeAttribute = (name: string): void => {
    removeAttribute(name)
    if (name === 'data-has-held-viewport') {
      layout()
    }
  }
  const canvas = { width: size.width, height: size.height }
  const terminal = {
    element,
    dimensions: { device: { cell: CELL, canvas }, css: { cell: CELL, canvas } },
    options: { scrollback: 0, scrollbar: undefined }
  }
  const fitAddon = new StableCellFitAddon()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the addon reads only element, dimensions and options.
  fitAddon.activate(terminal as unknown as Terminal)
  const resizePane = (height: number): void => {
    size.height = height
    layout()
    act(() => resizeCallbacks.forEach((callback) => callback()))
  }
  return { pane: { container, fitAddon, terminal: { element } }, fitAddon, resizePane }
}

function renderHeldPane(ownerGrid: { cols: number; rows: number }, paneHeight: number) {
  const mounted = mountPane(paneHeight, 400)
  const onFitHere = vi.fn()
  const renders = vi.fn()
  const view = render(
    <HeldPaneRemoteViewportChip
      pane={mounted.pane}
      ownerGrid={ownerGrid}
      onFitHere={onFitHere}
      renderHeader={(chip) => {
        renders(chip !== null)
        return (
          <div data-testid="title-row" className="pane-title-bar">
            <div className="flex min-w-0 flex-1">{chip}</div>
            <div className="pane-title-actions flex shrink-0">
              <button type="button">Split Terminal Right</button>
            </div>
          </div>
        )
      }}
    />
  )
  return { ...mounted, onFitHere, renders, view }
}

describe('HeldPaneRemoteViewportChip', () => {
  it('renders the pill in the title row ahead of the pane controls, not as an overlay', () => {
    renderHeldPane({ cols: 40, rows: 20 }, 600)

    const pill = screen.getByRole('group', { name: 'Sized for another window' })
    expect(screen.getByTestId('title-row').contains(pill)).toBe(true)
    expect(pill.className).not.toMatch(/\babsolute\b/)
    expect(pill.className).toMatch(/\bmin-w-0\b/)
    expect(
      pill.compareDocumentPosition(screen.getByText('Split Terminal Right')) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })

  it('measures the same grid with and without the pill row, so showing it never flickers', () => {
    // 592px host / 16px cells = 37 rows; the pill row alone would leave 566px = 35 rows.
    const { pane, renders, resizePane } = renderHeldPane({ cols: 50, rows: 35 }, 600)

    expect(pane.container.hasAttribute('data-has-held-viewport')).toBe(true)
    expect(pane.fitAddon.proposeDimensions()).toEqual({ cols: 50, rows: 37 })
    resizePane(600)
    resizePane(600)
    expect(renders.mock.calls.every(([shown]) => shown)).toBe(true)
  })

  it('measures the same grid with a fractional pane padding', () => {
    // 4.5px padding: the usual host is 384px (24 rows); held it is 358.5px plus a 25.5px reserve.
    const { pane, fitAddon } = mountPane(393, 400, 4.5)
    expect(fitAddon.proposeDimensions()).toEqual({ cols: 50, rows: 24 })

    pane.container.setAttribute('data-has-held-viewport', '')

    expect(fitAddon.proposeDimensions()).toEqual({ cols: 50, rows: 24 })
  })

  it('hides once the pane without the pill row matches the owner grid', () => {
    const { pane, resizePane } = renderHeldPane({ cols: 50, rows: 35 }, 600)

    resizePane(35 * CELL.height + 2 * PADDING_Y)

    expect(screen.queryByRole('group')).toBeNull()
    expect(pane.container.hasAttribute('data-has-held-viewport')).toBe(false)
  })

  it('claims the grid the pane keeps after the pill goes, so Fit here resizes the PTY once', () => {
    const { fitAddon, onFitHere, view } = renderHeldPane({ cols: 40, rows: 20 }, 600)

    fireEvent.click(screen.getByRole('button', { name: 'Fit here' }))
    expect(onFitHere).toHaveBeenCalledTimes(1)
    const claimed = onFitHere.mock.calls[0][0]

    view.unmount()
    expect(fitAddon.proposeDimensions()).toEqual(claimed)
  })
})
