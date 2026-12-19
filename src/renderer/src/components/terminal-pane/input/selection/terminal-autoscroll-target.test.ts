// @vitest-environment happy-dom
import type { Terminal } from '@xterm/xterm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getMiddleClickAutoscrollScrollPosition } from '@/hooks/app-commands/middle-click-autoscroll-model'
import { resolveXtermAutoscrollTarget } from './terminal-autoscroll-target'

// Mirrors installed xterm 6 structure: .xterm-viewport is unused legacy markup, while
// .xterm-scrollable-element wraps the screen and is driven through the public scrollLines API.
function makeTerminal(): {
  terminal: Terminal
  scrollableElement: HTMLElement
  viewportElement: HTMLElement
  active: { viewportY: number; baseY: number }
  scrollLines: ReturnType<typeof vi.fn<(lines: number) => void>>
} {
  const element = document.createElement('div')
  element.className = 'xterm terminal'
  const viewportElement = document.createElement('div')
  viewportElement.className = 'xterm-viewport'
  const scrollableElement = document.createElement('div')
  scrollableElement.className = 'xterm-scrollable-element'
  Object.defineProperty(scrollableElement, 'clientHeight', { value: 240, configurable: true })
  const screen = document.createElement('div')
  screen.className = 'xterm-screen'
  scrollableElement.appendChild(screen)
  element.append(viewportElement, scrollableElement)
  document.body.appendChild(element)

  const active = { viewportY: 10, baseY: 100 }
  const scrollLines = vi.fn<(lines: number) => void>((lines) => {
    active.viewportY = Math.min(active.baseY, Math.max(0, active.viewportY + lines))
  })
  const terminal = {
    element,
    rows: 12,
    buffer: { active },
    scrollLines
  } as unknown as Terminal
  return { terminal, scrollableElement, viewportElement, active, scrollLines }
}

describe('xterm autoscroll target', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('picks the xterm 6 scrollable element, not the unused viewport, and maps lines to pixels', () => {
    const { terminal, scrollableElement, viewportElement } = makeTerminal()

    const resolved = resolveXtermAutoscrollTarget(terminal)

    expect(resolved?.element).toBe(scrollableElement)
    expect(resolved?.element).not.toBe(viewportElement)
    // 240px over 12 rows is a 20px line; viewportY 10 of baseY 100 reads back as 200 of 2000px.
    expect(resolved?.scrollTarget.read()).toEqual({
      scrollLeft: 0,
      scrollTop: 200,
      maxScrollLeft: 0,
      maxScrollTop: 2000
    })
  })

  it('writes through scrollLines and clamps velocity output at the top and bottom of scrollback', () => {
    const { terminal, active, scrollLines } = makeTerminal()
    const resolved = resolveXtermAutoscrollTarget(terminal)
    expect(resolved).not.toBeNull()
    const scrollTarget = resolved!.scrollTarget

    scrollTarget.write({ scrollLeft: 0, scrollTop: 260 })
    expect(scrollLines).toHaveBeenCalledWith(3)
    expect(active.viewportY).toBe(13)

    const step = (pointerY: number) => {
      const current = scrollTarget.read()
      const next = getMiddleClickAutoscrollScrollPosition({
        anchorX: 0,
        anchorY: 100,
        pointerX: 0,
        pointerY,
        scrollLeft: current.scrollLeft,
        scrollTop: current.scrollTop,
        maxScrollLeft: current.maxScrollLeft,
        maxScrollTop: current.maxScrollTop,
        elapsedMs: 32
      })
      if (next) {
        scrollTarget.write(next)
      }
    }

    active.viewportY = 99
    step(10000)
    expect(active.viewportY).toBe(100)
    step(10000)
    expect(active.viewportY).toBe(100)

    active.viewportY = 1
    step(-10000)
    expect(active.viewportY).toBe(0)
    step(-10000)
    expect(active.viewportY).toBe(0)
  })

  it('falls back to the terminal element when no scrollable element exists yet', () => {
    const { terminal } = makeTerminal()
    terminal.element!.querySelector('.xterm-scrollable-element')?.remove()

    expect(resolveXtermAutoscrollTarget(terminal)?.element).toBe(terminal.element)
  })
})
