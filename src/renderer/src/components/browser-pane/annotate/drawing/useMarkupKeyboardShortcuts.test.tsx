// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { MarkupPaletteTools } from '../palette/MarkupPaletteTools'
import { registerAnnotateKeyPage } from '../palette/annotate-esc-ownership'
import { MARKUP_COLORS } from './markup-drawing-model'
import { useMarkupKeyboardShortcuts } from './useMarkupKeyboardShortcuts'

const leaves: (() => void)[] = []

beforeEach(() => {
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Macintosh')
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { browser: { onGuestEscape: () => () => {} } }
  })
  Object.defineProperty(Element.prototype, 'checkVisibility', {
    configurable: true,
    value: () => true
  })
  document.body.innerHTML = `
    <div id="explorer"><button id="explorer-row"></button></div>
    <div data-browser-page-pane-id="page-1">
      <div id="surface-1" data-browser-annotate-surface="page-1">
        <canvas id="draw-1"></canvas>
      </div>
    </div>`
})

afterEach(() => {
  for (const leave of leaves.splice(0)) {
    leave()
  }
  cleanup()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

function byId(id: string): HTMLElement {
  const element = document.getElementById(id)
  if (!element) {
    throw new Error(`missing #${id}`)
  }
  return element
}

function renderDraw() {
  leaves.push(registerAnnotateKeyPage('page-1', () => byId('surface-1')))
  const handlers = { undo: vi.fn(), redo: vi.fn(), onCancel: vi.fn() }
  renderHook(() =>
    useMarkupKeyboardShortcuts({
      pendingText: null,
      setPendingText: () => {},
      ...handlers,
      ownerPageId: 'page-1'
    })
  )
  return handlers
}

function press(target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  act(() => {
    target.dispatchEvent(event)
  })
  return event
}

const UNDO: KeyboardEventInit = { key: 'z', code: 'KeyZ', metaKey: true }

describe("Draw's undo keys", () => {
  it("leaves Cmd+Z from a control outside the page to that control's own undo", () => {
    const draw = renderDraw()

    const event = press(byId('explorer-row'), UNDO)

    expect(draw.undo).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
  })

  it('undoes and redoes from the body (after a stroke) and from inside the page', () => {
    const draw = renderDraw()

    press(document.body, UNDO)
    press(byId('draw-1'), UNDO)
    press(byId('draw-1'), { ...UNDO, shiftKey: true })

    expect(draw.undo).toHaveBeenCalledTimes(2)
    expect(draw.redo).toHaveBeenCalledTimes(1)
  })

  it("undoes from Draw's style popover, which portals to the body", () => {
    const draw = renderDraw()
    const noop = vi.fn()
    const view = render(
      <TooltipProvider>
        <MarkupPaletteTools
          tool="pen"
          onToolChange={noop}
          color={MARKUP_COLORS[0]}
          onColorChange={noop}
          width={4}
          onWidthChange={noop}
          fontSize={18}
          onFontSizeChange={noop}
          canUndo
          canRedo={false}
          onUndo={noop}
          onRedo={noop}
          onClear={noop}
          ownerPageId="page-1"
        />
      </TooltipProvider>
    )
    fireEvent.click(view.getByRole('button', { name: 'Color and thickness' }))
    const swatch = view.getByRole('button', { name: MARKUP_COLORS[1] })
    expect(byId('surface-1').contains(swatch)).toBe(false)

    const event = press(swatch, UNDO)

    expect(draw.undo).toHaveBeenCalledTimes(1)
    expect(event.defaultPrevented).toBe(true)
  })
})

describe("Draw's Escape key", () => {
  it('exits Draw even while hovering an open Done (Esc) tooltip', () => {
    const draw = renderDraw()
    const view = render(
      <TooltipProvider delayDuration={0}>
        <div data-browser-annotate-page="page-1">
          <Tooltip open>
            <TooltipTrigger asChild>
              <button type="button">Done</button>
            </TooltipTrigger>
            <TooltipContent>Done (Esc)</TooltipContent>
          </Tooltip>
        </div>
      </TooltipProvider>
    )

    const event = press(view.getByRole('button', { name: 'Done' }), { key: 'Escape' })

    expect(draw.onCancel).toHaveBeenCalledTimes(1)
    expect(event.defaultPrevented).toBe(true)
  })

  it('exits Draw when Escape is forwarded from a focused guest webview', () => {
    let guestEscapeHandler: ((event: { browserPageId: string }) => void) | null = null
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        browser: {
          onGuestEscape: (callback: (event: { browserPageId: string }) => void) => {
            guestEscapeHandler = callback
            return () => {
              guestEscapeHandler = null
            }
          }
        }
      }
    })
    const draw = renderDraw()

    act(() => guestEscapeHandler?.({ browserPageId: 'page-2' }))
    expect(draw.onCancel).not.toHaveBeenCalled()

    act(() => guestEscapeHandler?.({ browserPageId: 'page-1' }))
    expect(draw.onCancel).toHaveBeenCalledTimes(1)
  })

  it('does not steal Escape from an open popover or an unrelated input', () => {
    const draw = renderDraw()
    const noop = vi.fn()
    const view = render(
      <TooltipProvider>
        <input aria-label="Address bar" />
        <MarkupPaletteTools
          tool="pen"
          onToolChange={noop}
          color={MARKUP_COLORS[0]}
          onColorChange={noop}
          width={4}
          onWidthChange={noop}
          fontSize={18}
          onFontSizeChange={noop}
          canUndo={false}
          canRedo={false}
          onUndo={noop}
          onRedo={noop}
          onClear={noop}
          ownerPageId="page-1"
        />
      </TooltipProvider>
    )

    press(view.getByRole('textbox', { name: 'Address bar' }), { key: 'Escape' })
    expect(draw.onCancel).not.toHaveBeenCalled()

    fireEvent.click(view.getByRole('button', { name: 'Color and thickness' }))
    const swatch = view.getByRole('button', { name: MARKUP_COLORS[1] })
    press(swatch, { key: 'Escape' })
    expect(draw.onCancel).not.toHaveBeenCalled()
  })

  it('does not steal Escape from submenus, command dialogs, sheets, or hover cards', () => {
    const draw = renderDraw()
    for (const slot of [
      'dropdown-menu-sub-content',
      'context-menu-sub-content',
      'command-dialog-content',
      'sheet-content',
      'hover-card-content'
    ]) {
      const container = document.createElement('div')
      container.setAttribute('data-slot', slot)
      const item = document.createElement('button')
      container.append(item)
      document.body.append(container)

      const event = press(item, { key: 'Escape' })
      expect(draw.onCancel).not.toHaveBeenCalled()
      expect(event.defaultPrevented).toBe(false)
      container.remove()
    }
  })
})
