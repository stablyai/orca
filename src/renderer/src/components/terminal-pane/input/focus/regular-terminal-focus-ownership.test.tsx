// @vitest-environment happy-dom
import { useRef } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KEEPS_FOCUS_ATTRIBUTE } from '@/lib/overlay-interaction/focus-keeping-press'
import { cancelAllPendingTerminalImeInputContextRefocus } from '@/lib/text-input/ime/terminal-ime-input-context-refresh'
import { consumePageFocusLossForTerminalIme } from './regular-terminal-focus-ownership'
import { useRegularTerminalInputFocus } from './use-regular-terminal-input-focus'

describe('regular terminal focus ownership on window reactivation', () => {
  const setTerminalInputFocused = vi.fn()
  const originalUserAgent = navigator.userAgent
  const originalWindowApi = Object.getOwnPropertyDescriptor(window, 'api')

  function setUserAgent(value: string): void {
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value
    })
  }

  beforeEach(() => {
    setTerminalInputFocused.mockReset()
    setUserAgent('Mozilla/5.0 (X11; Linux x86_64)')
    cancelAllPendingTerminalImeInputContextRefocus()
    consumePageFocusLossForTerminalIme()
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { ui: { setTerminalInputFocused } }
    })
  })

  afterEach(() => {
    cleanup()
    cancelAllPendingTerminalImeInputContextRefocus()
    consumePageFocusLossForTerminalIme()
    setUserAgent(originalUserAgent)
    if (originalWindowApi) {
      Object.defineProperty(window, 'api', originalWindowApi)
    } else {
      Reflect.deleteProperty(window, 'api')
    }
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  function mountTerminalWithSidebar() {
    function Harness() {
      const containerRef = useRef<HTMLDivElement>(null)
      useRegularTerminalInputFocus({ containerRef })
      return (
        <>
          <div data-testid="sidebar" />
          <button type="button" data-testid="keeps-focus" {...{ [KEEPS_FOCUS_ATTRIBUTE]: '' }} />
          <div ref={containerRef} data-testid="terminal-container">
            <textarea className="xterm-helper-textarea" data-testid="terminal-helper" />
          </div>
        </>
      )
    }
    const view = render(<Harness />)
    return {
      sidebar: view.getByTestId('sidebar'),
      keepsFocusButton: view.getByTestId('keeps-focus'),
      helper: view.getByTestId('terminal-helper')
    }
  }

  it('cancels a pending macOS IME refocus when an activating sidebar click leaves focus on body', () => {
    setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
    const { helper, sidebar } = mountTerminalWithSidebar()

    helper.focus()
    window.dispatchEvent(new Event('blur'))
    window.dispatchEvent(new Event('focus'))

    // macOS IME refresh blurred the helper to body until next frame while keeping focus ownership armed.
    expect(document.activeElement).toBe(document.body)
    expect(setTerminalInputFocused).toHaveBeenLastCalledWith(true)

    sidebar.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
    expect(setTerminalInputFocused).toHaveBeenLastCalledWith(false)

    // Running the scheduled frame must not steal focus back into the terminal.
    vi.advanceTimersToNextFrame()
    expect(document.activeElement).toBe(document.body)
    expect(setTerminalInputFocused).toHaveBeenLastCalledWith(false)
  })

  it('aborts a deferred blur/focus reclaim when a sidebar click lands after focus', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
    const { helper, sidebar } = mountTerminalWithSidebar()

    helper.focus()
    window.dispatchEvent(new Event('blur'))
    helper.blur()
    window.dispatchEvent(new Event('focus'))
    sidebar.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
    vi.advanceTimersToNextFrame()

    expect(document.activeElement).toBe(document.body)
    expect(setTerminalInputFocused).toHaveBeenLastCalledWith(false)
  })

  it('aborts a blur/focus reclaim when a sidebar click lands before focus', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
    const { helper, sidebar } = mountTerminalWithSidebar()

    helper.focus()
    window.dispatchEvent(new Event('blur'))
    sidebar.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
    window.dispatchEvent(new Event('focus'))
    vi.advanceTimersToNextFrame()

    expect(document.activeElement).toBe(document.body)
    expect(setTerminalInputFocused).toHaveBeenLastCalledWith(false)
  })

  it('preserves deferred reclaim across duplicate focus and rapid blur-focus-blur-focus flaps', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
    const { helper } = mountTerminalWithSidebar()

    // Duplicate focus before the rAF settles must not cancel its own reclaim.
    helper.focus()
    window.dispatchEvent(new Event('blur'))
    helper.blur()
    window.dispatchEvent(new Event('focus'))
    window.dispatchEvent(new Event('focus'))
    vi.advanceTimersToNextFrame()
    expect(document.activeElement).toBe(helper)
    expect(setTerminalInputFocused).toHaveBeenLastCalledWith(true)

    // Rapid blur -> focus -> blur -> focus within one frame must retain the helper across the second blur.
    window.dispatchEvent(new Event('blur'))
    helper.blur()
    window.dispatchEvent(new Event('focus'))
    window.dispatchEvent(new Event('blur'))
    window.dispatchEvent(new Event('focus'))
    vi.advanceTimersToNextFrame()
    expect(document.activeElement).toBe(helper)
    expect(setTerminalInputFocused).toHaveBeenLastCalledWith(true)
  })

  it('cancels a pending macOS IME refocus on blur and restores the helper on the next focus', () => {
    setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
    const { helper } = mountTerminalWithSidebar()

    helper.focus()
    window.dispatchEvent(new Event('blur'))
    window.dispatchEvent(new Event('focus'))
    expect(document.activeElement).toBe(document.body)

    // Blur mid-refresh cancels the frame so focus stays off while unfocused.
    window.dispatchEvent(new Event('blur'))
    vi.advanceTimersToNextFrame()
    expect(document.activeElement).toBe(document.body)
    expect(setTerminalInputFocused).toHaveBeenLastCalledWith(false)

    // Next focus restores the exact helper.
    window.dispatchEvent(new Event('focus'))
    vi.advanceTimersToNextFrame()
    vi.advanceTimersToNextFrame()
    expect(document.activeElement).toBe(helper)
    expect(setTerminalInputFocused).toHaveBeenLastCalledWith(true)
  })

  it('keeps terminal focus on Cmd+Tab reactivation and focus-keeping chrome presses', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
    const { helper, keepsFocusButton } = mountTerminalWithSidebar()

    helper.focus()
    window.dispatchEvent(new Event('blur'))
    helper.blur()
    window.dispatchEvent(new Event('focus'))
    vi.advanceTimersToNextFrame()
    expect(document.activeElement).toBe(helper)
    expect(setTerminalInputFocused).toHaveBeenLastCalledWith(true)

    window.dispatchEvent(new Event('blur'))
    helper.blur()
    window.dispatchEvent(new Event('focus'))
    keepsFocusButton.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, cancelable: true })
    )
    vi.advanceTimersToNextFrame()
    expect(document.activeElement).toBe(helper)
    expect(setTerminalInputFocused).toHaveBeenLastCalledWith(true)
  })

  it('cancels a deferred blur/focus reclaim when another terminal container takes focus on macOS', () => {
    setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
    function Pane({ testId }: { testId: string }) {
      const containerRef = useRef<HTMLDivElement>(null)
      useRegularTerminalInputFocus({ containerRef })
      return (
        <div ref={containerRef}>
          <textarea className="xterm-helper-textarea" data-testid={testId} />
        </div>
      )
    }
    const view = render(
      <>
        <Pane testId="pane-left" />
        <Pane testId="pane-right" />
      </>
    )
    const left = view.getByTestId('pane-left')
    const right = view.getByTestId('pane-right')

    left.focus()
    window.dispatchEvent(new Event('blur'))
    left.blur()
    // Window focus schedules a deferred reclaim for pane-left; pane-right takes focus before that frame runs.
    window.dispatchEvent(new Event('focus'))
    setTerminalInputFocused.mockClear()
    right.focus()
    // pane-right starts a macOS IME refresh (temporarily blurring to body); pane-left's older reclaim must not steal focus back or clobber focus ownership.
    expect(document.activeElement).toBe(document.body)

    vi.advanceTimersToNextFrame()
    expect(document.activeElement).toBe(right)
    expect(setTerminalInputFocused).not.toHaveBeenCalledWith(false)
    expect(setTerminalInputFocused).toHaveBeenLastCalledWith(true)
  })
})
