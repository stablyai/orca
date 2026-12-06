// @vitest-environment happy-dom
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

function focusTerminal(textarea: HTMLTextAreaElement): void {
  textarea.dispatchEvent(new FocusEvent('focus'))
  // Flush xterm's _showCursor() RenderDebouncer rAF so the 500ms blink window starts from that render.
  vi.advanceTimersByTime(16)
}

function openFocusedTerminal(
  options: { cursorBlink?: boolean; cursorStyle?: 'block' | 'bar' | 'underline' } = {}
) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const terminal = new Terminal({
    cols: 40,
    rows: 10,
    cursorBlink: options.cursorBlink ?? true,
    cursorStyle: options.cursorStyle ?? 'block'
  })
  terminal.open(container)
  const rows = container.querySelector<HTMLElement>('.xterm-rows')
  const textarea = terminal.textarea
  if (!rows || !textarea) {
    throw new Error('Expected xterm DOM renderer elements')
  }
  vi.advanceTimersByTime(16)
  focusTerminal(textarea)
  return { container, terminal, rows, textarea }
}

function getInjectedStyles(container: HTMLElement): string {
  return Array.from(container.querySelectorAll('style'))
    .map((el) => el.textContent ?? '')
    .join('\n')
}

describe('xterm DOM cursor blink state machine', () => {
  const disposables: (() => void)[] = []
  let originalGetContextDescriptor: PropertyDescriptor | undefined

  beforeEach(() => {
    vi.useFakeTimers()
    originalGetContextDescriptor = Object.getOwnPropertyDescriptor(
      HTMLCanvasElement.prototype,
      'getContext'
    )
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      value: () => ({ measureText: () => ({ width: 10 }) })
    })
  })

  afterEach(() => {
    while (disposables.length > 0) {
      disposables.pop()?.()
    }
    if (originalGetContextDescriptor) {
      Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', originalGetContextDescriptor)
    } else {
      Reflect.deleteProperty(HTMLCanvasElement.prototype, 'getContext')
    }
    vi.restoreAllMocks()
    document.body.replaceChildren()
    vi.useRealTimers()
  })

  it('uses static xterm-cursor-blink-off CSS rules without keyframes or animations', () => {
    const { container, terminal } = openFocusedTerminal({ cursorBlink: true })
    disposables.push(() => terminal.dispose())

    const css = getInjectedStyles(container)
    expect(css).not.toContain('@keyframes')
    expect(css).not.toContain('animation:')
    expect(css).toContain(
      '.xterm-focus:not(.xterm-cursor-blink-idle):not(.xterm-cursor-blink-off) .xterm-cursor.xterm-cursor-blink.xterm-cursor-block'
    )
    expect(css).toContain(
      '.xterm-focus:not(.xterm-cursor-blink-idle).xterm-cursor-blink-off .xterm-cursor.xterm-cursor-blink.xterm-cursor-bar { box-shadow: none;}'
    )
    expect(css).toContain(
      '.xterm-focus:not(.xterm-cursor-blink-idle).xterm-cursor-blink-off .xterm-cursor.xterm-cursor-blink.xterm-cursor-underline { border-bottom-style: hidden;}'
    )
  })

  it('toggles xterm-cursor-blink-off every 500ms while focused, resets phase on cursor-row render, and stops on blur, idle, cursorBlink=false, and dispose', () => {
    const { terminal, rows, textarea } = openFocusedTerminal({ cursorBlink: true })
    disposables.push(() => terminal.dispose())

    // Starts ON (no off class), toggles OFF at 500ms and back ON at 1000ms.
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(false)
    vi.advanceTimersByTime(499)
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(false)
    vi.advanceTimersByTime(1)
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(true)
    vi.advanceTimersByTime(500)
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(false)

    // Mid-OFF phase: rendering the cursor row resets phase to ON and restarts the 500ms window.
    vi.advanceTimersByTime(500)
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(true)
    terminal.refresh(0, 0)
    vi.advanceTimersByTime(16)
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(false)
    vi.advanceTimersByTime(450)
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(false)
    vi.advanceTimersByTime(60)
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(true)

    // Blur clears the blink interval and class; document mousedown while blurred does not restart it.
    textarea.dispatchEvent(new FocusEvent('blur'))
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(false)
    document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    vi.advanceTimersByTime(2000)
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(false)

    // Refocus resumes blinking; 5-minute idle stops blinking solid ON.
    focusTerminal(textarea)
    vi.advanceTimersByTime(500)
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(true)
    vi.advanceTimersByTime(300_000)
    expect(rows.classList.contains('xterm-cursor-blink-idle')).toBe(true)
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(false)
    vi.advanceTimersByTime(2000)
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(false)

    // Mousedown wakes from idle; disabling cursorBlink via option stops blinking.
    document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(rows.classList.contains('xterm-cursor-blink-idle')).toBe(false)
    vi.advanceTimersByTime(500)
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(true)

    terminal.options.cursorBlink = false
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(false)
    vi.advanceTimersByTime(2000)
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(false)

    // Re-enabling cursorBlink resumes blinking, and DECSCUSR steady block (CSI 2 SP q) stops it.
    terminal.options.cursorBlink = true
    vi.advanceTimersByTime(16)
    vi.advanceTimersByTime(500)
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(true)
    terminal.write('\x1b[2 q')
    vi.advanceTimersByTime(50)
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(false)
    vi.advanceTimersByTime(2000)
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(false)

    // Re-enable blinking via DECSCUSR (CSI 1 SP q) then verify dispose clears the interval.
    terminal.write('\x1b[1 q')
    vi.advanceTimersByTime(550)
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(true)
    terminal.dispose()
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(false)
    vi.advanceTimersByTime(2000)
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(false)
  })

  it('stops blink timer mutations when the cursor is hidden or scrolled out of view and resumes on recovery', () => {
    const { terminal, rows } = openFocusedTerminal({ cursorBlink: true })
    disposables.push(() => terminal.dispose())

    // Populate scrollback so the viewport can scroll away from the cursor row.
    terminal.write(`${'line\r\n'.repeat(25)}prompt`)
    vi.advanceTimersByTime(50)

    // Baseline: visible focused cursor toggles off at 500ms.
    vi.advanceTimersByTime(500)
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(true)

    const toggleSpy = vi.spyOn(rows.classList, 'toggle')

    // 1. DECTCEM hide (CSI ?25l): stops toggling for 60s (even after mousedown); show (CSI ?25h) resumes.
    terminal.write('\x1b[?25l')
    vi.advanceTimersByTime(50)
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(false)
    toggleSpy.mockClear()
    document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    vi.advanceTimersByTime(60_000)
    expect(toggleSpy).not.toHaveBeenCalled()
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(false)

    terminal.write('\x1b[?25h')
    vi.advanceTimersByTime(50)
    vi.advanceTimersByTime(500)
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(true)

    // 2. Scrolled into scrollback (cursor outside viewport): stops toggling for 60s; scrollToBottom resumes.
    terminal.scrollToTop()
    vi.advanceTimersByTime(50)
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(false)
    toggleSpy.mockClear()
    document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    vi.advanceTimersByTime(60_000)
    expect(toggleSpy).not.toHaveBeenCalled()
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(false)

    terminal.scrollToBottom()
    vi.advanceTimersByTime(50)
    vi.advanceTimersByTime(500)
    expect(rows.classList.contains('xterm-cursor-blink-off')).toBe(true)
  })
})
